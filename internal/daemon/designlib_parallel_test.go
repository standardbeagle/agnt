package daemon

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
	"github.com/stretchr/testify/require"
)

// parallelFamily is a family whose examples list their states longest
// first, so the plan's sort by assignment length is exercised too. The
// last character of id names its examples: "#a0", "#a1" ...
func parallelFamily(id string, examples int, parts ...string) *familyPlan {
	f := &familyPlan{id: id}
	for x := range examples {
		b := Bundle{label: "x", path: "/", example: designlib.ExampleIdentity{Family: id, BaseFP: fmt.Sprintf("%08x", x), Route: "/", Selector: fmt.Sprintf("#%s%d", id[7:], x)}}
		for i := len(parts) - 1; i >= 0; i-- {
			for j := len(parts) - 1; j > i; j-- {
				b.states = append(b.states, renderState{assignment: designlib.NewAssignment(parts[i], parts[j])})
			}
		}
		for i := len(parts) - 1; i >= 0; i-- {
			b.states = append(b.states, renderState{assignment: designlib.NewAssignment(parts[i])})
		}
		b.states = append(b.states, renderState{assignment: designlib.NewAssignment()})
		f.examples = append(f.examples, b)
		f.used += len(b.states)
	}
	return f
}

func stateKey(x designlib.ExampleIdentity, a designlib.Assignment) string {
	return x.Selector + " " + strings.Join(a, ",")
}

func jobKey(job *stateJob) string {
	return stateKey(job.bundle.example, job.bundle.states[0].assignment)
}

// fakeStates renders a measured record per state without Chrome. It
// records each state's partners and how many renders overlap.
type fakeStates struct {
	refuse   func(key string) bool
	trial    func(job *stateJob) removalTrial
	gate     func(ctx context.Context, key string)
	mu       sync.Mutex
	partners map[string][]string
	open     atomic.Int32
	peak     atomic.Int32
	finished atomic.Int32
}

func (f *fakeStates) render(ctx context.Context, job *stateJob) {
	n := f.open.Add(1)
	defer f.open.Add(-1)
	defer f.finished.Add(1)
	for p := f.peak.Load(); n > p && !f.peak.CompareAndSwap(p, n); p = f.peak.Load() {
	}
	key := jobKey(job)
	if f.gate != nil {
		f.gate(ctx, key)
	}
	s := job.bundle.states[0]
	e := designlib.Evidence{Label: "x", Intent: "probe", Assignment: s.assignment, Key: s.assignment.LogicalKey(), Example: job.bundle.example, Origin: "rendered", Reachable: "unknown", Render: "pure",
		Env: designlib.Environment{ViewportW: 1280, Chrome: "test"}, PadRect: designlib.Rect{W: 10, H: 10}, Longhands: map[string]string{"color": "red"}, Measurement: &designlib.StateMeasurement{Width: 10, Height: 10}}
	if f.refuse != nil && f.refuse(key) {
		e.Label = strings.Repeat("x", 65)
	}
	var seen []string
	for _, p := range job.partners {
		seen = append(seen, stateKey(p.record.Example, p.record.Assignment))
		job.equal[p.index] = len(seen)%2 == 1
	}
	f.mu.Lock()
	f.partners[key] = seen
	f.mu.Unlock()
	if len(s.assignment) == 1 {
		job.notes = append(job.notes, stateNoteEntry{"/", errors.New(key)})
	}
	if f.trial != nil {
		job.trial = f.trial(job)
	}
	job.inspected = true
	job.result = renderedState{evidence: e, shot: []byte(key)}
}

type planResult struct {
	graph     *designlib.StateGraph
	audits    []*familyAudit
	notes     []string
	partners  map[string][]string
	remaining int
	progress  []int
	planned   []int
	peak      int32
}

// renderFake renders a plan with the fake. With reverse set, it lets the
// started state latest in plan order finish first, every time, once as
// many states have started as the pool and the waves allow.
func renderFake(t *testing.T, workers int, families []*familyPlan, remaining int, fake *fakeStates, reverse bool) planResult {
	t.Helper()
	order := map[string]int{}
	shorter := map[string][]string{}
	for _, f := range families {
		for _, b := range f.examples {
			states := slices.Clone(b.states)
			slices.SortStableFunc(states, func(x, y renderState) int { return len(x.assignment) - len(y.assignment) })
			for _, s := range states {
				key := stateKey(b.example, s.assignment)
				order[key] = len(order)
				for _, o := range states {
					if len(o.assignment) < len(s.assignment) {
						shorter[key] = append(shorter[key], stateKey(b.example, o.assignment))
					}
				}
			}
		}
	}
	type arrival struct {
		key     string
		release chan struct{}
	}
	arrivals := make(chan arrival, len(order))
	if reverse {
		fake.gate = func(ctx context.Context, key string) {
			release := make(chan struct{})
			arrivals <- arrival{key, release}
			select {
			case <-release:
			case <-ctx.Done():
			}
		}
	}
	fake.partners = map[string][]string{}
	res := planResult{remaining: remaining}
	v := &designVisitor{workers: workers}
	v.progress = func(done, planned int) {
		res.progress = append(res.progress, done)
		res.planned = append(res.planned, planned)
	}
	r := &stateRenderer{visitor: v, renderOne: fake.render}
	res.graph = designlib.NewStateGraph()
	done := make(chan error, 1)
	go func() {
		var err error
		res.audits, err = r.renderAll(t.Context(), families, &res.remaining, nil, res.graph)
		done <- err
	}()
	if reverse {
		released := map[string]bool{}
		waiting := map[string]chan struct{}{}
		runnable := func() int {
			n := 0
			for key := range order {
				if !released[key] && !slices.ContainsFunc(shorter[key], func(k string) bool { return !released[k] }) {
					n++
				}
			}
			return min(n, workers)
		}
		for len(released) < len(order) {
			for len(waiting) < runnable() {
				a := wait.For(t, "a state to start", arrivals)
				waiting[a.key] = a.release
			}
			last := ""
			for key := range waiting {
				if last == "" || order[key] > order[last] {
					last = key
				}
			}
			close(waiting[last])
			delete(waiting, last)
			released[last] = true
		}
	}
	require.NoError(t, wait.For(t, "the plan to render", done))
	res.notes, res.partners, res.peak = v.stateNotes, fake.partners, fake.peak.Load()
	require.Equal(t, int32(0), fake.open.Load())
	for i, done := range res.progress {
		require.Equal(t, i+1, done)
		require.Equal(t, len(order), res.planned[i])
	}
	require.Len(t, res.progress, len(order))
	return res
}

func requireSameRender(t *testing.T, serial, parallel planResult) {
	t.Helper()
	require.Equal(t, serial.graph, parallel.graph)
	require.Equal(t, serial.notes, parallel.notes)
	require.Equal(t, serial.partners, parallel.partners)
	require.Equal(t, serial.remaining, parallel.remaining)
	require.Equal(t, serial.progress, parallel.progress)
	require.Len(t, parallel.audits, len(serial.audits))
	for i := range serial.audits {
		require.Equal(t, serial.audits[i].equal, parallel.audits[i].equal)
		require.Equal(t, *serial.audits[i].family.coverage.Checks, *parallel.audits[i].family.coverage.Checks)
	}
}

func TestStates_ParallelCommitsInPlanOrder(t *testing.T) {
	plan := func() []*familyPlan {
		return []*familyPlan{
			parallelFamily("0000000a", 2, "self.pseudo.hover=on", "self.pseudo.focus=on", "self.pseudo.active=on"),
			parallelFamily("0000000b", 2, "self.pseudo.hover=on", "self.pseudo.focus=on"),
		}
	}
	trial := func(job *stateJob) removalTrial {
		if job.length() != 1 {
			return removalTrial{}
		}
		key := jobKey(job)
		return removalTrial{entered: true, skipped: 1, tries: []removalTry{
			{ran: true, removal: designlib.Removal{Rule: ".a", Property: "color", Declaration: "color: " + key, Render: "pure", Unchanged: true}},
			{},
			{ran: true, failed: true, removal: designlib.Removal{Rule: ".a", Property: "color", Declaration: "color: red", Render: "not_rendered: capture timeout"}},
			// Too long to store, so dropped and counted as skipped.
			{ran: true, removal: designlib.Removal{Rule: ".a", Property: "color", Declaration: strings.Repeat("x", 1025), Render: "pure"}},
		}}
	}
	serial := renderFake(t, 1, plan(), 9, &fakeStates{trial: trial}, false)
	require.Equal(t, int32(1), serial.peak)
	require.Len(t, serial.graph.Evidence, 2*7+2*4)
	// Plan order: the first family's examples, each base first.
	require.Equal(t, "#a0", serial.graph.Evidence[0].Example.Selector)
	require.Empty(t, serial.graph.Evidence[0].Assignment)
	require.Equal(t, []string{"#a0 "}, serial.partners["#a0 self.pseudo.hover=on"])
	require.Len(t, serial.partners["#a0 self.pseudo.focus=on,self.pseudo.hover=on"], 3, "every single of the example, as a serial render compares")
	require.NotEmpty(t, serial.audits[0].equal)
	require.Equal(t, designlib.StateChecks{Removals: 9, RemovalFailed: 3, RemovalSkipped: 3 * 3}, *serial.audits[0].family.coverage.Checks)
	for _, workers := range []int{1, 3, 5} { // five states are ready at once at most, in this order
		parallel := renderFake(t, workers, plan(), 9, &fakeStates{trial: trial}, true)
		require.Equal(t, int32(workers), parallel.peak, "never more than the pool, and all of it")
		requireSameRender(t, serial, parallel)
	}
}

func TestStates_ParallelRemovalBudgetsInPlanOrder(t *testing.T) {
	trial := func(job *stateJob) removalTrial {
		if job.length() != 1 {
			return removalTrial{}
		}
		ok := designlib.Removal{Rule: ".a", Property: "color", Declaration: "color: red", Render: "pure"}
		failed := ok
		failed.Render = "not_rendered: capture timeout"
		return removalTrial{entered: true, skipped: 1, tries: []removalTry{{ran: true, removal: ok}, {}, {ran: true, failed: true, removal: failed}, {ran: true, removal: ok}}}
	}
	removals := func(res planResult) []int {
		var n []int
		for _, e := range res.graph.Evidence {
			n = append(n, len(e.Measurement.Removals))
		}
		return n
	}
	plan := func() []*familyPlan {
		return []*familyPlan{parallelFamily("0000000a", 2, "self.pseudo.hover=on", "self.pseudo.focus=on"), parallelFamily("0000000b", 2, "self.pseudo.hover=on", "self.pseudo.focus=on")}
	}
	t.Run("crawl", func(t *testing.T) {
		serial := renderFake(t, 1, plan(), 5, &fakeStates{trial: trial}, false)
		// The second state runs out mid-way. Later states find the budget
		// spent on entry and count nothing.
		require.Equal(t, designlib.StateChecks{Removals: 5, RemovalFailed: 2, RemovalSkipped: 5}, *serial.audits[0].family.coverage.Checks)
		require.Equal(t, designlib.StateChecks{}, *serial.audits[1].family.coverage.Checks)
		require.Equal(t, 0, serial.remaining)
		require.Equal(t, []int{0, 3, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0}, removals(serial))
		requireSameRender(t, serial, renderFake(t, 6, plan(), 5, &fakeStates{trial: trial}, true))
	})
	t.Run("family", func(t *testing.T) {
		capped := func() []*familyPlan {
			families := plan()
			families[0].used = designlib.MaxFamilyEvidence - 3
			return families
		}
		serial := renderFake(t, 1, capped(), 100, &fakeStates{trial: trial}, false)
		require.Equal(t, designlib.StateChecks{Removals: 3, RemovalFailed: 1, RemovalSkipped: 2 + 3*5}, *serial.audits[0].family.coverage.Checks)
		require.Equal(t, designlib.StateChecks{Removals: 12, RemovalFailed: 4, RemovalSkipped: 8}, *serial.audits[1].family.coverage.Checks)
		require.Equal(t, 85, serial.remaining)
		requireSameRender(t, serial, renderFake(t, 6, capped(), 100, &fakeStates{trial: trial}, true))
	})
}

func TestStates_ParallelRefusedRecordIsNoPartner(t *testing.T) {
	// The first example's base is too large to store. The second family
	// overruns the family budget, so its second example's base is refused
	// only by what precedes it in plan order.
	const over = designlib.MaxFamilyEvidence - 1
	var classes []string
	for i := range over {
		classes = append(classes, fmt.Sprintf("self.class.c%d=on", i))
	}
	plan := func() []*familyPlan {
		big := &familyPlan{id: "0000000b"}
		for x := range 2 {
			b := Bundle{label: "x", path: "/", example: designlib.ExampleIdentity{Family: "0000000b", BaseFP: fmt.Sprintf("%08x", x), Route: "/", Selector: fmt.Sprintf("#b%d", x)}}
			b.states = append(b.states, renderState{assignment: designlib.NewAssignment()})
			for _, c := range classes[:max(1, over*(1-x))] {
				b.states = append(b.states, renderState{assignment: designlib.NewAssignment(c)})
			}
			big.examples = append(big.examples, b)
			big.used += len(b.states)
		}
		return []*familyPlan{parallelFamily("0000000a", 1, "self.pseudo.hover=on", "self.pseudo.focus=on"), big}
	}
	refuse := func(key string) bool { return key == "#a0 " }
	serial := renderFake(t, 1, plan(), 0, &fakeStates{refuse: refuse}, false)
	require.Empty(t, serial.partners["#a0 self.pseudo.hover=on"])
	require.Equal(t, []string{"#a0 self.pseudo.focus=on", "#a0 self.pseudo.hover=on"}, serial.partners["#a0 self.pseudo.focus=on,self.pseudo.hover=on"])
	require.Equal(t, []string{"#b0 "}, serial.partners["#b0 self.class.c0=on"])
	require.Empty(t, serial.partners["#b1 self.class.c0=on"])
	require.Equal(t, 2, serial.graph.Skipped["0000000b"].NotRendered["budget"])
	for pair := range serial.audits[0].equal {
		require.Less(t, pair[0], len(serial.graph.Evidence))
	}
	requireSameRender(t, serial, renderFake(t, 6, plan(), 0, &fakeStates{refuse: refuse}, false))
}

func TestStates_ParallelCancelWaitsForWorkers(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	started := make(chan struct{}, 64)
	fake := &fakeStates{partners: map[string][]string{}, gate: func(ctx context.Context, _ string) {
		started <- struct{}{}
		<-ctx.Done()
	}}
	families := []*familyPlan{parallelFamily("0000000a", 8, "self.pseudo.hover=on")}
	r := &stateRenderer{visitor: &designVisitor{workers: 4}, renderOne: fake.render}
	remaining := 0
	done := make(chan error, 1)
	go func() {
		_, err := r.renderAll(ctx, families, &remaining, nil, designlib.NewStateGraph())
		done <- err
	}()
	for range 4 {
		wait.For(t, "a render to start", started)
	}
	cancel()
	require.ErrorIs(t, wait.For(t, "the plan to stop", done), context.Canceled)
	require.Equal(t, int32(0), fake.open.Load(), "no render outlives the plan")
	require.Equal(t, int32(4), fake.finished.Load())
	require.Equal(t, int32(4), fake.peak.Load())
}

func TestStates_ParallelPanicReachesCaller(t *testing.T) {
	fake := &fakeStates{partners: map[string][]string{}, gate: func(_ context.Context, key string) {
		if key == "#a1 self.pseudo.hover=on" {
			panic("render broke")
		}
	}}
	r := &stateRenderer{visitor: &designVisitor{workers: 3}, renderOne: fake.render}
	remaining := 0
	defer func() {
		v := recover()
		require.NotNil(t, v)
		require.Contains(t, fmt.Sprint(v), "render broke")
		require.Equal(t, int32(0), fake.open.Load())
	}()
	r.renderAll(t.Context(), []*familyPlan{parallelFamily("0000000a", 3, "self.pseudo.hover=on")}, &remaining, nil, designlib.NewStateGraph())
	t.Fatal("the worker's panic was swallowed")
}
