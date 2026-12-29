package main

import (
	"os"
	"sync"

	"github.com/standardbeagle/agnt/internal/platform"
)

// turnTree finds and stops the processes one agent turn started.
//
// Cancelling a turn's context only kills the agent CLI itself (the SDK starts
// it with exec.CommandContext). A tool command the agent had already launched
// — the runaway the user pressed Ctrl+C to stop — is orphaned and keeps
// running. The tree is therefore captured while it is still linked to this
// process, before the cancel, and stopped afterwards.
//
// Only children that appeared after the baseline are followed, so helpers
// this process started earlier (a daemon auto-start, a PTY child) are never
// touched.
type turnTree struct {
	self     int
	baseline map[int]bool
	scan     func() ([]platform.ProcInfo, error)
	identify func(pid int) (platform.ProcessIdentity, bool)
	kill     func(id platform.ProcessIdentity)
}

// newTurnTree records this process's current children as the baseline. Call
// it immediately before starting the turn.
func newTurnTree() *turnTree {
	t := &turnTree{
		self:     os.Getpid(),
		scan:     platform.Scan,
		identify: platform.IdentifyProcess,
		kill:     func(id platform.ProcessIdentity) { _ = platform.KillProcess(id, 2) },
	}
	t.baseline = map[int]bool{}
	if procs, err := t.scan(); err == nil {
		for _, p := range procs {
			if p.PPID == t.self {
				t.baseline[p.PID] = true
			}
		}
	}
	return t
}

// capture returns every process descended from a child of this process that
// was not in the baseline, deepest first. An enumeration failure yields nil:
// the interrupt still cancels the turn, it just cannot reach the orphans.
//
// It returns identities, not PIDs: the cancel comes in between and ends many of
// these processes, and their PIDs may be others' by the time stop runs.
func (t *turnTree) capture() []platform.ProcessIdentity {
	procs, err := t.scan()
	if err != nil {
		return nil
	}
	return turnDescendants(procs, t.self, t.baseline, t.identify)
}

// stop terminates the captured processes and returns once each has been
// signalled and reaped or escalated.
func (t *turnTree) stop(ids []platform.ProcessIdentity) {
	var wg sync.WaitGroup
	for _, id := range ids {
		wg.Add(1)
		go func(id platform.ProcessIdentity) {
			defer wg.Done()
			t.kill(id)
		}(id)
	}
	wg.Wait()
}

// turnDescendants returns the processes descended from the children of self
// that are not in baseline, deepest first so a parent cannot respawn or wait
// on a child that is about to be stopped. self and baseline members are never
// returned, and a cycle in a torn snapshot cannot loop. A process older than
// the one its parent PID names is no child of it and is left out with
// everything under it: on Windows an orphan keeps the PID of a dead parent, and
// a process of this turn may have been given that PID.
func turnDescendants(procs []platform.ProcInfo, self int, baseline map[int]bool,
	identify func(pid int) (platform.ProcessIdentity, bool),
) []platform.ProcessIdentity {
	children := make(map[int][]int, len(procs))
	for _, p := range procs {
		if p.PID > 1 && p.PID != self {
			children[p.PPID] = append(children[p.PPID], p.PID)
		}
	}

	root, ok := identify(self)
	if !ok {
		return nil
	}
	var out []platform.ProcessIdentity
	seen := map[int]bool{self: true}
	// ancestor is the nearest one still there: a parent that exited since the
	// scan has no identity, but its children may be running.
	var walk func(pid int, ancestor platform.ProcessIdentity)
	walk = func(pid int, ancestor platform.ProcessIdentity) {
		if seen[pid] {
			return
		}
		id, alive := identify(pid)
		if alive && !id.CouldBeChildOf(ancestor) {
			return
		}
		seen[pid] = true
		if alive {
			ancestor = id
		}
		for _, c := range children[pid] {
			walk(c, ancestor)
		}
		if alive {
			out = append(out, id)
		}
	}
	for _, c := range children[self] {
		if !baseline[c] {
			walk(c, root)
		}
	}
	return out
}
