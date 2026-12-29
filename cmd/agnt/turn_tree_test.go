package main

import (
	"errors"
	"strconv"
	"testing"

	"github.com/standardbeagle/agnt/internal/platform"
	"github.com/stretchr/testify/assert"
)

// bornInPIDOrder identifies every process, with a higher PID born later.
func bornInPIDOrder(pid int) (platform.ProcessIdentity, bool) {
	return platform.ProcessIdentity{PID: pid, Birth: strconv.Itoa(pid)}, true
}

func pidsOf(ids []platform.ProcessIdentity) []int {
	var pids []int
	for _, id := range ids {
		pids = append(pids, id.PID)
	}
	return pids
}

func TestTurnDescendants(t *testing.T) {
	const self = 100
	procs := []platform.ProcInfo{
		{PID: 1, PPID: 0},
		{PID: self, PPID: 50},
		{PID: 50, PPID: 1},     // our parent (the shell)
		{PID: 110, PPID: self}, // a helper started before the turn
		{PID: 111, PPID: 110},  // ...and its child
		{PID: 200, PPID: self}, // the agent CLI for this turn
		{PID: 210, PPID: 200},  // its tool shell
		{PID: 220, PPID: 210},  // the runaway command
		{PID: 300, PPID: 1},    // unrelated
	}
	baseline := map[int]bool{110: true}

	got := pidsOf(turnDescendants(procs, self, baseline, bornInPIDOrder))

	assert.Equal(t, []int{220, 210, 200}, got, "the turn's tree, deepest first")
	for _, never := range []int{1, 50, self, 110, 111, 300} {
		assert.NotContains(t, got, never)
	}
}

func TestTurnDescendants_NothingNew(t *testing.T) {
	procs := []platform.ProcInfo{{PID: 100, PPID: 1}, {PID: 110, PPID: 100}}
	assert.Empty(t, turnDescendants(procs, 100, map[int]bool{110: true}, bornInPIDOrder))
}

// A torn snapshot can show a parent/child cycle (pid reuse between reads).
// The walk must terminate and must never return this process.
func TestTurnDescendants_CycleTerminates(t *testing.T) {
	procs := []platform.ProcInfo{
		{PID: 200, PPID: 100},
		{PID: 210, PPID: 200},
		{PID: 200, PPID: 210},
		{PID: 100, PPID: 210},
	}
	got := pidsOf(turnDescendants(procs, 100, nil, bornInPIDOrder))
	assert.ElementsMatch(t, []int{200, 210}, got)
}

// A dead process's PID went to the agent CLI of this turn (200). Windows still
// records it as the parent of the dead one's child, which is no part of the
// turn, and neither is what that child started.
func TestTurnDescendants_LeavesOutTheChildOfAnEarlierHolderOfThePID(t *testing.T) {
	procs := []platform.ProcInfo{
		{PID: 200, PPID: 100},
		{PID: 210, PPID: 200},
		{PID: 50, PPID: 200}, // older than the 200 of this turn
		{PID: 300, PPID: 50},
	}
	assert.Equal(t, []int{210, 200}, pidsOf(turnDescendants(procs, 100, nil, bornInPIDOrder)))
}

// A parent that exits between the scan and the look at it does not hide the
// child it left running.
func TestTurnDescendants_FindsTheChildOfAParentThatJustExited(t *testing.T) {
	procs := []platform.ProcInfo{{PID: 200, PPID: 100}, {PID: 210, PPID: 200}}
	got := turnDescendants(procs, 100, nil, func(pid int) (platform.ProcessIdentity, bool) {
		if pid == 200 {
			return platform.ProcessIdentity{}, false
		}
		return bornInPIDOrder(pid)
	})
	assert.Equal(t, []int{210}, pidsOf(got))
}

func TestTurnTree_CaptureAndStop(t *testing.T) {
	var killed []platform.ProcessIdentity
	tree := &turnTree{
		self:     100,
		baseline: map[int]bool{110: true},
		identify: bornInPIDOrder,
		scan: func() ([]platform.ProcInfo, error) {
			return []platform.ProcInfo{
				{PID: 110, PPID: 100},
				{PID: 200, PPID: 100},
				{PID: 210, PPID: 200},
			}, nil
		},
	}
	captured := tree.capture()
	assert.Equal(t, []int{210, 200}, pidsOf(captured))

	// By now the PIDs may be others'. The kill must be told who was captured.
	tree.identify = nil
	done := make(chan platform.ProcessIdentity, len(captured))
	tree.kill = func(id platform.ProcessIdentity) { done <- id }
	tree.stop(captured)
	close(done)
	for id := range done {
		killed = append(killed, id)
	}
	assert.ElementsMatch(t, []platform.ProcessIdentity{{PID: 210, Birth: "210"}, {PID: 200, Birth: "200"}}, killed)
}

// When the process table cannot be read the interrupt must still be usable:
// capture reports nothing rather than failing.
func TestTurnTree_ScanFailureCapturesNothing(t *testing.T) {
	tree := &turnTree{self: 100, scan: func() ([]platform.ProcInfo, error) {
		return nil, errors.New("no /proc")
	}}
	assert.Nil(t, tree.capture())
}
