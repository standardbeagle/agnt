package platform

import (
	"errors"
	"fmt"
	"sync"
)

// The walk behind KillProcessTree, apart from the OS so it can be tested with
// invented process tables. Only Windows uses it: a Unix kill reaches a process
// group instead.

// treeProcess is a process in a tree being killed. Its PID stays its own until
// release.
type treeProcess interface {
	identity() ProcessIdentity
	kill() error
	release()
}

type treeHost struct {
	// self is this process's PID. It is never killed, nor is anything below it.
	self int
	scan func() ([]ProcInfo, error)
	// open returns the process holding pid now and its recorded parent PID, or
	// a nil process when nothing holds the PID.
	open func(pid int) (p treeProcess, parent int, err error)
}

// treeKillPasses bounds how often the table is read for processes started
// while the ones found before were being killed.
const treeKillPasses = 3

// killTree kills root and its descendants, and releases them all at the end. A
// parent link counts only when the child was born no earlier than the parent,
// whose PID is held for the whole kill, so a link left over from an earlier
// holder of that PID is not followed.
func killTree(root treeProcess, h treeHost) error {
	members := map[int]treeProcess{root.identity().PID: root}
	defer func() {
		for _, m := range members {
			m.release()
		}
	}()

	var errs []error
	// The tree is collected before anything is killed, while it is whole.
	found, err := collectTree(members, h)
	batch := append([]treeProcess{root}, found...)
	for pass := 0; ; pass++ {
		if len(batch) == 0 {
			break
		}
		if pass == treeKillPasses {
			errs = append(errs, fmt.Errorf("pid %d: its descendants keep starting processes; %d left running", root.identity().PID, len(batch)))
			break
		}
		errs = append(errs, killAll(batch)...)
		batch, err = collectTree(members, h)
	}
	// Only the last look counts: it covers whatever an earlier one missed.
	if err != nil {
		errs = append(errs, fmt.Errorf("find descendants of pid %d: %w", root.identity().PID, err))
	}
	return errors.Join(errs...)
}

// collectTree adds to members every process below them and returns the ones it
// added.
func collectTree(members map[int]treeProcess, h treeHost) ([]treeProcess, error) {
	procs, err := h.scan()
	if err != nil {
		return nil, err
	}
	children := make(map[int][]int, len(procs))
	for _, p := range procs {
		if p.PID > 1 && p.PID != h.self {
			children[p.PPID] = append(children[p.PPID], p.PID)
		}
	}
	queue := make([]int, 0, len(members))
	for pid := range members {
		queue = append(queue, pid)
	}
	var added []treeProcess
	var errs []error
	for len(queue) > 0 {
		parent := queue[0]
		queue = queue[1:]
		for _, pid := range children[parent] {
			if _, seen := members[pid]; seen {
				continue
			}
			p, ppid, err := h.open(pid)
			if err != nil {
				errs = append(errs, err)
				continue
			}
			if p == nil {
				continue // exited since the scan
			}
			if ppid != parent || !p.identity().CouldBeChildOf(members[parent].identity()) {
				p.release()
				continue
			}
			members[pid] = p
			added = append(added, p)
			queue = append(queue, pid)
		}
	}
	return added, errors.Join(errs...)
}

func killAll(batch []treeProcess) []error {
	errs := make([]error, len(batch))
	var wg sync.WaitGroup
	for i, p := range batch {
		wg.Go(func() { errs[i] = p.kill() })
	}
	wg.Wait()
	return errs
}
