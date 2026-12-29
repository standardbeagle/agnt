package platform

import (
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"
)

// fakeTree is an invented process table for killTree.
type fakeTree struct {
	mu       sync.Mutex
	procs    map[int]*fakeTreeProc
	killed   []int
	released []int
	openErr  map[int]error
	// onKill runs for each kill, to model what happens meanwhile.
	onKill func(pid int)
}

type fakeTreeProc struct {
	tree   *fakeTree
	id     ProcessIdentity
	parent int
}

func (p *fakeTreeProc) identity() ProcessIdentity { return p.id }

func (p *fakeTreeProc) release() { p.tree.released = append(p.tree.released, p.id.PID) }

func (p *fakeTreeProc) kill() error {
	p.tree.mu.Lock()
	defer p.tree.mu.Unlock()
	p.tree.killed = append(p.tree.killed, p.id.PID)
	if p.tree.onKill != nil {
		p.tree.onKill(p.id.PID)
	}
	return nil
}

func (f *fakeTree) add(pid, parent int, birth string) {
	if f.procs == nil {
		f.procs = map[int]*fakeTreeProc{}
	}
	f.procs[pid] = &fakeTreeProc{tree: f, id: ProcessIdentity{PID: pid, Birth: birth}, parent: parent}
}

func (f *fakeTree) kill(root, self int) error {
	return killTree(f.procs[root], treeHost{
		self: self,
		scan: func() ([]ProcInfo, error) {
			var procs []ProcInfo
			for pid, p := range f.procs {
				procs = append(procs, ProcInfo{PID: pid, PPID: p.parent})
			}
			return procs, nil
		},
		open: func(pid int) (treeProcess, int, error) {
			if err := f.openErr[pid]; err != nil {
				return nil, 0, err
			}
			return f.procs[pid], f.procs[pid].parent, nil
		},
	})
}

func (f *fakeTree) requireKilled(t *testing.T, want ...int) {
	t.Helper()
	slices.Sort(f.killed)
	if !slices.Equal(f.killed, want) {
		t.Fatalf("killed %v, want %v", f.killed, want)
	}
}

func TestKillTree_FollowsOnlyLinksToThisHolderOfThePID(t *testing.T) {
	f := &fakeTree{}
	f.add(10, 1, "100") // root
	f.add(11, 10, "110")
	f.add(12, 11, "120")
	f.add(13, 10, "90")  // older than the root: the child of an earlier PID 10
	f.add(14, 13, "130") // under it
	f.add(20, 1, "150")  // unrelated

	if err := f.kill(10, 999); err != nil {
		t.Fatal(err)
	}
	f.requireKilled(t, 10, 11, 12)
	for _, pid := range []int{10, 11, 12, 13} {
		if !slices.Contains(f.released, pid) {
			t.Errorf("pid %d was opened and never released", pid)
		}
	}
}

// The port holder can be what this process was started from (an IDE, a shell).
func TestKillTree_SparesThisProcessAndWhatItStarted(t *testing.T) {
	f := &fakeTree{}
	f.add(10, 1, "100")
	f.add(11, 10, "110") // this process
	f.add(12, 11, "120")
	f.add(13, 10, "130")

	if err := f.kill(10, 11); err != nil {
		t.Fatal(err)
	}
	f.requireKilled(t, 10, 13)
}

func TestKillTree_CatchesAProcessStartedMeanwhile(t *testing.T) {
	f := &fakeTree{}
	f.add(10, 1, "100")
	f.onKill = func(pid int) {
		if pid == 10 {
			f.add(15, 10, "150")
		}
	}
	if err := f.kill(10, 999); err != nil {
		t.Fatal(err)
	}
	f.requireKilled(t, 10, 15)
}

func TestKillTree_SaysWhenItGivesUp(t *testing.T) {
	f := &fakeTree{}
	f.add(10, 1, "100")
	f.onKill = func(pid int) { f.add(pid+1, pid, "100") } // never ends
	err := f.kill(10, 999)
	if err == nil || !strings.Contains(err.Error(), "left running") {
		t.Fatalf("err = %v, want it to say that processes are left", err)
	}
}

func TestKillTree_ReportsADescendantItCannotOpen(t *testing.T) {
	denied := errors.New("access denied")
	f := &fakeTree{openErr: map[int]error{11: denied}}
	f.add(10, 1, "100")
	f.add(11, 10, "110")
	if err := f.kill(10, 999); !errors.Is(err, denied) {
		t.Fatalf("err = %v, want %v", err, denied)
	}
	f.requireKilled(t, 10)
}

func TestCouldBeChildOf(t *testing.T) {
	for _, c := range []struct {
		child, parent string
		want          bool
	}{
		{"200", "100", true},
		{"100", "100", true},
		{"99", "100", false},
		{"1700000000.000002", "1700000000.000001", true},
		{"1700000000.000001", "1700000001.000000", false},
		{"", "100", false},
		{"100", "", false},
		{"x", "100", false},
	} {
		got := ProcessIdentity{PID: 2, Birth: c.child}.CouldBeChildOf(ProcessIdentity{PID: 1, Birth: c.parent})
		if got != c.want {
			t.Errorf("born %q, parent born %q: %v, want %v", c.child, c.parent, got, c.want)
		}
	}
}
