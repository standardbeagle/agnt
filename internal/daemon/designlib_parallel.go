package daemon

import (
	"context"
	"fmt"
	"maps"
	"runtime"
	"runtime/debug"
	"slices"
	"sync"
	"sync/atomic"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

// State rendering spends almost all its time waiting on Chrome, so plan
// states render in several sealed contexts at once. Examples are
// independent. Inside one, states run in waves by assignment length:
// inspect and experiments read only the example's base sample and its
// records one assignment shorter. One goroutine commits states in plan
// order, so evidence, IDs, budgets, notes and findings equal a serial
// render.

// renderWorkers is the default bound on open render contexts.
func renderWorkers() int {
	return min(6, max(1, runtime.NumCPU()/2))
}

// stateJob renders one plan state. Its fields are job-local until the
// committer reads them after the state's wave has rendered.
type stateJob struct {
	audit  *familyAudit // read only while rendering
	bundle Bundle       // the example, with this one state
	budget int          // removals the crawl could fund at plan start
	// base is the example's base sample. A base state leaves its own.
	base     renderSample
	partners []partner
	result   renderedState
	// inspected means the capture went through inspect, so its shot can be
	// a partner's.
	inspected bool
	equal     map[int]bool // partner state index -> no stable pixel change
	trial     removalTrial
	notes     []stateNoteEntry
	styles    []styleRead
	styleTry  int // removal try whose capture is reading, or -1
}

type stateNoteEntry struct {
	path string
	err  error
}

// styleRead is one <style> text the job's context read, replayed against
// the crawl's text budget at commit.
type styleRead struct {
	text string
	try  int // -1 for the state itself
}

// partner is a kept record that later states of its example compare with.
type partner struct {
	index  int // state index in the example
	record designlib.Evidence
	shot   []byte // set when pure, inspected and within the shot limit
}

func (j *stateJob) length() int { return len(j.bundle.states[0].assignment) }

func (j *stateJob) find(assignment designlib.Assignment) *partner {
	for i := range j.partners {
		if slices.Equal(j.partners[i].record.Assignment, assignment) {
			return &j.partners[i]
		}
	}
	return nil
}

// keepStyle shares a kept copy when there is one. Whether a new text fits
// the budget is decided at commit, in plan order.
func (j *stateJob) keepStyle(v *designVisitor) func(string) (string, bool) {
	return func(text string) (string, bool) {
		if len(text) > maxSheetText {
			return "", false
		}
		j.styles = append(j.styles, styleRead{text, j.styleTry})
		if kept, ok := v.keptStyle(text); ok {
			return kept, true
		}
		return text, true
	}
}

func (j *stateJob) partner(index int, record designlib.Evidence) *partner {
	p := &partner{index: index, record: record}
	if j.inspected && record.Render == "pure" && j.result.shot != nil && len(j.result.shot) <= designlib.MaxShotBytes {
		p.shot = j.result.shot
	}
	return p
}

// renderJob renders the job's state in a context of its own.
func (r *stateRenderer) renderJob(ctx context.Context, job *stateJob) {
	w := *r
	w.job, w.base = job, job.base
	job.result = w.render(ctx, job.bundle)[0]
	job.base = w.base
	// Later waves read the sample while the committer finishes this record.
	job.base.evidence.MatchedRules = slices.Clone(job.base.evidence.MatchedRules)
	job.base.evidence.Diagnostics = slices.Clone(job.base.evidence.Diagnostics)
}

// exampleRun is one example's states, sorted by assignment length.
type exampleRun struct {
	audit *familyAudit
	jobs  []*stateJob
	waves []int  // end of each wave in jobs
	at    [2]int // plan position of jobs[0]: in the plan, in its family
	// The example goroutine writes predicted before a wave's rendered
	// closes. The committer writes committed before its settled closes.
	// Nil is a record the graph refuses.
	predicted, committed []*partner
	certain              []bool // per wave, owned by the example goroutine
	index                []int  // state -> family record index, once kept
	rendered, settled    []chan struct{}
}

func newExampleRun(a *familyAudit, b Bundle, at [2]int, budget int) *exampleRun {
	states := slices.Clone(b.states)
	slices.SortStableFunc(states, func(x, y renderState) int { return len(x.assignment) - len(y.assignment) })
	run := &exampleRun{audit: a, at: at, predicted: make([]*partner, len(states)), committed: make([]*partner, len(states)), index: make([]int, len(states))}
	for i, s := range states {
		if i > 0 && len(s.assignment) != len(states[i-1].assignment) {
			run.waves = append(run.waves, i)
		}
		job := &stateJob{audit: a, bundle: b, budget: budget, equal: map[int]bool{}, styleTry: -1}
		job.bundle.states = []renderState{s}
		run.jobs = append(run.jobs, job)
	}
	if len(states) > 0 {
		run.waves = append(run.waves, len(states))
	}
	run.certain = make([]bool, len(run.waves))
	for range run.waves {
		run.rendered = append(run.rendered, make(chan struct{}))
		run.settled = append(run.settled, make(chan struct{}))
	}
	return run
}

func (run *exampleRun) wave(w int) (lo, hi int) {
	if w > 0 {
		lo = run.waves[w-1]
	}
	return lo, run.waves[w]
}

// partnerWave is the wave one assignment shorter than wave w, or -1.
func (run *exampleRun) partnerWave(w int) int {
	lo, _ := run.wave(w)
	for p := w - 1; p >= 0; p-- {
		if l, _ := run.wave(p); run.jobs[l].length() == run.jobs[lo].length()-1 {
			return p
		}
	}
	return -1
}

type planRender struct {
	r         *stateRenderer // the workers' template, read only meanwhile
	graph     *designlib.StateGraph
	remaining *int
	renderOne func(context.Context, *stateJob)
	spawn     func(func())
	// pool bounds open contexts. window bounds the examples started but
	// not yet committed, and so the PNGs held.
	pool, window  chan struct{}
	done, planned int
}

// renderAll renders every plan state and commits them in plan order. It
// returns once no worker is left, with the crawl's error if cancelled.
func (r *stateRenderer) renderAll(parent context.Context, families []*familyPlan, remaining *int, check *designRecheck, graph *designlib.StateGraph) ([]*familyAudit, error) {
	workers := r.visitor.workers
	if workers <= 0 {
		workers = renderWorkers()
	}
	pr := &planRender{r: r, graph: graph, remaining: remaining, renderOne: r.renderOne, pool: make(chan struct{}, workers), window: make(chan struct{}, 2*workers)}
	if pr.renderOne == nil {
		pr.renderOne = r.renderJob
	}
	var audits []*familyAudit
	var runs []*exampleRun
	inFamily := map[string]int{}
	for _, f := range families {
		f.coverage.Checks = &designlib.StateChecks{}
		a := &familyAudit{contexts: r.visitor.contexts, family: f, check: check, remaining: remaining, equal: map[[2]int]bool{}}
		audits = append(audits, a)
		for _, b := range f.examples {
			runs = append(runs, newExampleRun(a, b, [2]int{pr.planned, inFamily[b.example.Family]}, *remaining))
			pr.planned += len(b.states)
			inFamily[b.example.Family] += len(b.states)
		}
	}
	ctx, cancel := context.WithCancel(parent)
	var wg sync.WaitGroup
	var failure atomic.Pointer[string]
	pr.spawn = func(fn func()) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() {
				if v := recover(); v != nil {
					msg := fmt.Sprintf("%v\n%s", v, debug.Stack())
					failure.CompareAndSwap(nil, &msg)
					cancel()
				}
			}()
			fn()
		}()
	}
	pr.spawn(func() {
		for _, run := range runs {
			select {
			case pr.window <- struct{}{}:
			case <-ctx.Done():
				return
			}
			pr.spawn(func() { pr.example(ctx, run) })
		}
	})
	err := func() error {
		defer func() { cancel(); wg.Wait() }()
		return pr.commit(ctx, runs)
	}()
	if msg := failure.Load(); msg != nil {
		panic("state render worker: " + *msg)
	}
	if err != nil {
		return nil, err
	}
	for _, a := range audits {
		a.records = nil
	}
	return audits, nil
}

// example renders one example wave by wave. A wave starts once the wave
// it compares with is known: predicted, or else committed.
func (pr *planRender) example(ctx context.Context, run *exampleRun) {
	var base renderSample
	for w := range run.waves {
		lo, hi := run.wave(w)
		var partners []partner
		if p := run.partnerWave(w); p >= 0 {
			views := run.predicted
			if !run.certain[p] {
				select {
				case <-run.settled[p]:
				case <-ctx.Done():
					return
				}
				views = run.committed
			}
			plo, phi := run.wave(p)
			for _, view := range views[plo:phi] {
				if view != nil {
					partners = append(partners, *view)
				}
			}
		}
		var wave sync.WaitGroup
		for _, job := range run.jobs[lo:hi] {
			job.base, job.partners = base, partners
			wave.Add(1)
			pr.spawn(func() {
				defer wave.Done()
				select {
				case pr.pool <- struct{}{}:
				case <-ctx.Done():
					return
				}
				defer func() { <-pr.pool }()
				if ctx.Err() != nil {
					return // the slot came free because the crawl stopped
				}
				pr.renderOne(ctx, job)
			})
		}
		wave.Wait()
		if ctx.Err() != nil {
			return
		}
		for _, job := range run.jobs[lo:hi] {
			if job.length() == 0 {
				base = job.base
			}
		}
		run.certain[w] = pr.predict(run, lo, hi)
		close(run.rendered[w])
	}
}

// predict decides a wave's records as partners before they commit. That
// is safe when neither graph budget can refuse them (no more states
// precede them in plan order than the budgets allow) and what a later
// wave reads is the same whether the removal budgets keep none or all of
// their removals. A record only grows with removals, so the two ends
// bound every outcome.
func (pr *planRender) predict(run *exampleRun, lo, hi int) bool {
	certain := true
	for i := lo; i < hi; i++ {
		job := run.jobs[i]
		none := pr.r.settle(job.result.clone())
		withAll := job.result.clone()
		for _, try := range job.trial.tries {
			if try.ran {
				keepRemoval(&withAll.evidence, try.removal)
			}
		}
		all := pr.r.settle(withAll)
		keeps, sure := graphKeeps(all)
		keepsNone, sureNone := graphKeeps(none)
		if run.at[0]+i >= designlib.MaxEvidence || run.at[1]+i >= designlib.MaxFamilyEvidence || !sure || !sureNone || keeps != keepsNone || !samePartner(none, all) {
			certain = false
			continue
		}
		if keeps {
			all.ClearRefusal()
			run.predicted[i] = job.partner(i, all)
		}
	}
	return certain
}

// graphKeeps is whether graph.Add stores e when neither budget binds.
// Shot storage runs in between and can drop the shot, so sure reports
// whether that could change the answer.
func graphKeeps(e designlib.Evidence) (keeps, sure bool) {
	e.ClearRefusal()
	keeps = e.FitsStorage()
	if e.Shot == "" {
		return keeps, true
	}
	e.Shot = ""
	for _, why := range []string{"shot budget", "shot storage failed"} {
		if e.ShotUnavailable = why; e.FitsStorage() != keeps {
			return keeps, false
		}
	}
	return keeps, true
}

// samePartner compares what inspect and experiments read from a partner.
func samePartner(x, y designlib.Evidence) bool {
	return x.Render == y.Render && x.PadRect == y.PadRect && maps.Equal(x.Longhands, y.Longhands) &&
		slices.EqualFunc(x.MatchedRules, y.MatchedRules, designlib.MatchedRule.SameSelector)
}

// clone copies what settle and keepRemoval write, so a prediction leaves
// the state as rendered.
func (s renderedState) clone() renderedState {
	e := &s.evidence
	if e.Measurement != nil {
		m := *e.Measurement
		m.Removals = slices.Clone(m.Removals)
		e.Measurement = &m
	}
	e.MatchedRules = slices.Clone(e.MatchedRules)
	for i := range e.MatchedRules {
		e.MatchedRules[i].Served = nil // shared with the committer
	}
	e.Diagnostics = slices.Clone(e.Diagnostics)
	return s
}

// commit applies states in plan order as soon as each wave has rendered,
// and releases an example's results once it is committed.
func (pr *planRender) commit(ctx context.Context, runs []*exampleRun) error {
	for _, run := range runs {
		for w := range run.waves {
			select {
			case <-run.rendered[w]:
			case <-ctx.Done():
				return ctx.Err()
			}
			lo, hi := run.wave(w)
			for i := lo; i < hi; i++ {
				pr.state(run, i)
			}
			close(run.settled[w])
		}
		run.jobs, run.predicted, run.committed = nil, nil, nil
		select {
		case <-pr.window:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return nil
}

// state commits one rendered state as the serial render did once its
// context closed: removal budgets, <style> budget, notes, finishing with
// shot storage, then graph.Add and the audit's records.
func (pr *planRender) state(run *exampleRun, i int) {
	a, job, v := run.audit, run.jobs[i], pr.r.visitor
	s := job.result
	reached := pr.spendRemovals(a, job, &s.evidence)
	keepStyles(v, job, reached, &s.evidence)
	for _, n := range job.notes {
		v.stateNote(n.path, n.err)
	}
	e := pr.r.finish(s)
	if len(a.records) == 0 {
		a.start = len(pr.graph.Evidence)
	}
	at := len(a.records)
	pr.graph.Add(e)
	a.records = pr.graph.Evidence[a.start:]
	if len(a.records) > at {
		run.index[i] = at
		for j, same := range job.equal {
			a.equal[[2]int{run.index[j], at}] = same
		}
		run.committed[i] = job.partner(i, a.records[at])
	}
	pr.done++
	if v.progress != nil {
		v.progress(pr.done, pr.planned)
	}
}

// spendRemovals spends the crawl and family removal budgets in plan order
// as the serial experiments did, and returns how many tries it reached.
func (pr *planRender) spendRemovals(a *familyAudit, job *stateJob, e *designlib.Evidence) int {
	t := job.trial
	if !t.entered || *pr.remaining == 0 {
		return 0
	}
	f := a.family
	checks := f.coverage.Checks
	checks.RemovalSkipped += t.skipped
	reached := len(t.tries)
	for k, try := range t.tries {
		switch {
		case *pr.remaining <= 0 || f.used+checks.Removals >= designlib.MaxFamilyEvidence:
			reached = min(reached, k)
			checks.RemovalSkipped++
		case !try.ran:
			checks.RemovalSkipped++
		default:
			checks.Removals++
			*pr.remaining--
			if try.failed {
				checks.RemovalFailed++
			}
			if !keepRemoval(e, try.removal) {
				checks.RemovalSkipped++
			}
		}
	}
	return reached
}

// keepStyles replays a job's <style> reads against the crawl's text
// budget in plan order. A text the budget refuses loses its source
// lookup, as it would have when read.
func keepStyles(v *designVisitor, job *stateJob, reached int, e *designlib.Evidence) {
	for _, read := range job.styles {
		if read.try >= reached {
			continue
		}
		kept, ok := v.keepStyleText(read.text)
		for i := range e.MatchedRules {
			s := e.MatchedRules[i].Served
			if s == nil || s.Unread != "" || s.Text != read.text {
				continue
			}
			if ok {
				s.Text = kept
			} else {
				s.Text, s.Unread = "", styleBudgetUnread
			}
		}
	}
}
