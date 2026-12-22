package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"os"
	"slices"
	"sort"
	"strings"
	"time"

	cdp "github.com/chromedp/chromedp"

	"github.com/standardbeagle/agnt/internal/coverage"
	"github.com/standardbeagle/agnt/internal/coverage/crawl"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

// A component crawl re-reads only the pages that hold one component,
// plans and renders that family's states using all the room left in the
// library (MaxEvidence minus the other families' records), and merges the
// result into the existing store (designlib.Store.ApplyComponent). No links
// are followed.

type componentCrawl struct {
	query    string // the family as asked: a name or fingerprint
	family   string // fingerprint, once known
	name     string
	selector string
	paths    []string
	previous *designlib.StateGraph // the graph the merge must still find
	free     bool                  // the one-component store
	planOnly bool
	result   map[string]any // what the run published
}

func validateComponentQuery(q designQuery, free bool) error {
	switch {
	case q.MaxPages != 0 || q.MaxDepth != 0:
		return errors.New("max_pages and max_depth do not apply to a crawl of one component: it reads only the pages that hold it and follows no links")
	case q.States != nil && !*q.States:
		return errors.New("states: false does not apply to a crawl of one component: rendering its states is what it does")
	case q.Selector != "" && len(q.Start) != 1:
		return errors.New("selector needs exactly one start path: the page that shows the element")
	case free && len(q.Start) != 1:
		return errors.New("without the design library a crawl reads one page: name it with exactly one start path")
	case len(q.Selector) > designlib.MaxSelectorLen || strings.ContainsAny(q.Selector, "\x00\n\r"):
		return errors.New("selector must be one CSS selector on one line")
	}
	return nil
}

// matchComponents finds a family by fingerprint, else by name.
func matchComponents(comps []designlib.Component, query string) []designlib.Component {
	for _, c := range comps {
		if c.Family == query {
			return []designlib.Component{c}
		}
	}
	var out []designlib.Component
	for _, c := range comps {
		if strings.EqualFold(c.Name, query) {
			out = append(out, c)
		}
	}
	return out
}

func ambiguousComponent(query string, matches []designlib.Component) error {
	var ids []string
	for _, c := range matches {
		ids = append(ids, c.Name+" ("+c.Family+")")
	}
	return fmt.Errorf("%q names %d components; crawl one by fingerprint: %s", query, len(matches), strings.Join(ids, ", "))
}

// selectComponent resolves what a component crawl reads: the fewest stored
// routes that show every variant of the family, plus any start pages. A
// family the store does not hold, or a selector, is resolved on the page.
func selectComponent(st *designlib.Store, q designQuery, free bool) (*componentCrawl, error) {
	if err := validateComponentQuery(q, free); err != nil {
		return nil, err
	}
	cc := &componentCrawl{query: q.Family, selector: q.Selector, previous: st.StateGraph(), free: free, planOnly: q.Plan}
	var paths []string
	if q.Selector == "" {
		matches := matchComponents(st.Summary().Components, q.Family)
		switch {
		case len(matches) > 1:
			return nil, ambiguousComponent(q.Family, matches)
		case len(matches) == 1:
			cc.family, cc.name = matches[0].Family, matches[0].Name
			if !free {
				var err error
				if paths, err = componentRoutes(st.Pages(), cc.family); err != nil {
					return nil, err
				}
			}
		case len(q.Start) == 0:
			return nil, fmt.Errorf("no component %q in the library: name a page that shows it with start", q.Family)
		}
	}
	for _, s := range q.Start {
		if !slices.Contains(paths, s) {
			paths = append(paths, s)
		}
	}
	if len(paths) == 0 {
		return nil, fmt.Errorf("no stored route shows %s: name a page that shows it with start", q.Family)
	}
	cc.paths = paths
	return cc, nil
}

// componentRoutes is the smallest set of stored routes that together show
// every variant of family. Same-origin stored paths only, refused the same
// way a crawl refuses a link.
func componentRoutes(pages []designlib.Page, family string) ([]string, error) {
	type candidate struct {
		path     string
		variants map[string]bool
	}
	var candidates []candidate
	variants := map[string]string{} // fp -> why it cannot be read
	for _, p := range pages {
		has := map[string]bool{}
		for _, c := range p.Obs.Components {
			if c.Family == family {
				has[c.FP] = true
			}
		}
		if len(has) == 0 {
			continue
		}
		why := crawl.SkipReason(p.Path)
		if !strings.HasPrefix(p.Path, "/") || strings.HasPrefix(p.Path, "//") {
			why = "not a same-origin path"
		}
		for fp := range has {
			if _, seen := variants[fp]; !seen || why == "" {
				variants[fp] = why
			}
		}
		if why == "" {
			candidates = append(candidates, candidate{p.Path, has})
		}
	}
	if len(variants) == 0 {
		return nil, fmt.Errorf("no stored route shows %s", family)
	}
	for _, fp := range slices.Sorted(func(yield func(string) bool) {
		for fp := range variants {
			if !yield(fp) {
				return
			}
		}
	}) {
		if why := variants[fp]; why != "" {
			return nil, fmt.Errorf("variant %s is only on routes a crawl does not read (%s)", fp, why)
		}
	}
	sort.Slice(candidates, func(i, j int) bool { return candidates[i].path < candidates[j].path })
	sets := make([]map[string]bool, len(candidates))
	for i, c := range candidates {
		sets[i] = c.variants
	}
	var out []string
	for _, i := range smallestCover(sets, len(variants)) {
		out = append(out, candidates[i].path)
	}
	return out, nil
}

// smallestCover picks the fewest sets that cover want distinct members:
// exactly for a few candidates, greedily for many (a set cover).
func smallestCover(sets []map[string]bool, want int) []int {
	covers := func(pick []int) bool {
		seen := map[string]bool{}
		for _, i := range pick {
			for fp := range sets[i] {
				seen[fp] = true
			}
		}
		return len(seen) == want
	}
	if len(sets) <= 16 {
		for size := 1; size <= len(sets); size++ {
			pick := make([]int, size)
			var try func(at, from int) bool
			try = func(at, from int) bool {
				if at == size {
					return covers(pick)
				}
				for i := from; i <= len(sets)-(size-at); i++ {
					pick[at] = i
					if try(at+1, i+1) {
						return true
					}
				}
				return false
			}
			if try(0, 0) {
				return pick
			}
		}
	}
	seen := map[string]bool{}
	var pick []int
	for len(seen) < want {
		best, gain := -1, 0
		for i, s := range sets {
			n := 0
			for fp := range s {
				if !seen[fp] {
					n++
				}
			}
			if n > gain {
				best, gain = i, n
			}
		}
		if best < 0 {
			break
		}
		pick = append(pick, best)
		for fp := range sets[best] {
			seen[fp] = true
		}
	}
	sort.Ints(pick)
	return pick
}

// familyAtJS asks design-lib.js which recorded family holds the element.
const familyAtJS = `window.__devtool_designlib.familyAt(%s,%s)`

// afterRead resolves the family on the page in hand, before its
// screenshots: by the element a selector names, or by name.
func (cc *componentCrawl) afterRead(ctx context.Context, obs designlib.PageObs) error {
	if cc.family != "" {
		return nil
	}
	if cc.selector != "" {
		var known []string
		for _, c := range obs.Components {
			known = append(known, c.Family)
		}
		sel, _ := json.Marshal(cc.selector)
		list, _ := json.Marshal(known)
		var family *string
		if err := cdp.Run(ctx, cdp.Evaluate(fmt.Sprintf(familyAtJS, sel, list), &family)); err != nil {
			return fmt.Errorf("selector %q on %s: %w", cc.selector, obs.URL, err)
		}
		if family == nil || *family == "" {
			return fmt.Errorf("no component holds the element %q on %s: the selector matches nothing, or nothing around it reads as a component", cc.selector, obs.URL)
		}
		cc.family = *family
		return nil
	}
	page := designlib.Page{Route: coverage.Template(obs.URL), Path: obs.URL, Obs: obs}
	switch matches := matchComponents(designlib.Summarize([]designlib.Page{page}, nil).Components, cc.query); len(matches) {
	case 0:
		return nil // another start page may show it
	case 1:
		cc.family, cc.name = matches[0].Family, matches[0].Name
	default:
		return ambiguousComponent(cc.query, matches)
	}
	return nil
}

func (cc *componentCrawl) budget() int {
	if cc.free {
		return designlib.MaxEvidence
	}
	return designlib.ComponentBudget(cc.previous, cc.family)
}

func (cc *componentCrawl) label() string {
	switch {
	case cc.name != "":
		return cc.name
	case cc.query != "":
		return cc.query
	case cc.selector != "":
		return "the component at " + cc.selector
	}
	return cc.family
}

// run reads the pages into v's temporary store, plans the family, and
// renders and merges it into st. A plan-only run stops after planning.
func (cc *componentCrawl) run(ctx context.Context, v *designVisitor, guard *crawlGuard, st *designlib.Store, shots bool) error {
	started := time.Now()
	read := v.store
	for _, path := range cc.paths {
		if _, err := v.Visit(ctx, path); err != nil {
			return fmt.Errorf("reading %s: %w", path, err)
		}
		v.state.mu.Lock()
		v.state.visited++
		v.state.mu.Unlock()
	}
	if cc.family == "" {
		return fmt.Errorf("no component %q on %s", cc.query, strings.Join(cc.paths, ", "))
	}
	states, components := read.RenderInputs()
	at := slices.IndexFunc(components, func(c designlib.Component) bool { return c.Family == cc.family })
	if at < 0 {
		return fmt.Errorf("%s is no longer on the pages read (%s), or its CSS could not be read", cc.label(), strings.Join(cc.paths, ", "))
	}
	component := components[at]
	if cc.name == "" {
		if m := matchComponents(read.Summary().Components, cc.family); len(m) == 1 {
			cc.name = m[0].Name
		}
	}
	v.state.mu.Lock()
	v.state.family, v.state.name = cc.family, cc.name
	v.state.mu.Unlock()
	room := cc.budget()
	plan, left := reserveStatesWithin(renderSummary{states, []designlib.Component{component}}, nil, room, room)
	if len(plan.families) == 0 {
		return fmt.Errorf("%s has no example whose states can be rendered on the pages read", cc.label())
	}
	readRoutes := map[string]bool{}
	for _, p := range read.Pages() {
		readRoutes[p.Route] = true
	}
	planned := componentPlanOf(cc, plan.families[0], cc.paths, st, "page", time.Now())
	if cc.planOnly {
		v.state.mu.Lock()
		v.state.plan = &planned
		v.state.mu.Unlock()
		cc.result = planWire(planned)
		return nil
	}
	v.state.planStates(plannedStates(plan))
	// Facts the crawl did not re-read stay unknown: an untested rule may
	// have its context on a stored route this run skipped.
	if v.contexts != nil {
		for _, p := range st.Pages() {
			if !readRoutes[p.Route] {
				v.contexts[p.Route] = contextPage{Partial: true}
			}
		}
	}
	v.state.setPhase("rendering states")
	pages := read.Pages()
	v.store, v.shots = st, shots
	v.publish = func(ctx context.Context, graph *designlib.StateGraph) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		v.state.setPhase("finishing")
		info := designlib.Refresh{At: time.Now(), Name: cc.name, Routes: len(pages), Seconds: int(time.Since(started).Seconds())}
		if len(cc.paths) == 1 {
			info.StartPath = cc.paths[0]
		}
		apply := st.ApplyComponent
		if cc.free && holdsOtherComponent(st, cc.family) {
			apply = st.ReplaceComponent
		}
		if err := apply(cc.previous, graph, cc.family, pages, info); err != nil {
			return err
		}
		importShots(read, st, cc.family)
		return st.Save()
	}
	if err := v.renderPlan(ctx, guard, plan, left, nil); err != nil {
		return err
	}
	if st.StateGraph() == cc.previous {
		return errors.New("the crawl ended before its states were published")
	}
	cc.result = componentResult(st.StateGraph(), cc.family, cc.name)
	return nil
}

func holdsOtherComponent(st *designlib.Store, family string) bool {
	for _, p := range st.Pages() {
		if slices.ContainsFunc(p.Obs.Components, func(c designlib.PageComponent) bool { return c.Family != family }) {
			return true
		}
	}
	if g := st.StateGraph(); g != nil {
		for id := range g.Skipped {
			if id != family {
				return true
			}
		}
	}
	return false
}

// importShots moves the family's variant screenshots from the temporary
// store, within the real store's budgets; one that does not fit is left out.
func importShots(from, to *designlib.Store, family string) {
	for _, p := range from.Pages() {
		for _, c := range p.Obs.Components {
			if c.Family != family {
				continue
			}
			file := from.ShotPath(c.FP)
			if file == "" {
				continue
			}
			if png, err := os.ReadFile(file); err == nil {
				_ = to.PutShot(c.FP, png)
			}
		}
	}
}

func plannedStates(plan statePlan) int {
	n := 0
	for _, f := range plan.families {
		n += f.used
	}
	return n
}

// componentPlanOf describes a planned family for the plan answer.
func componentPlanOf(cc *componentCrawl, family *familyPlan, paths []string, st *designlib.Store, basis string, at time.Time) designlib.CrawlPlan {
	p := designlib.CrawlPlan{Family: cc.family, Name: cc.name, States: family.used, Variants: len(family.examples),
		Routes: slices.Clone(paths), Basis: basis, BasisAt: at, NotPlanned: "0"}
	if p.Name == "" {
		p.Name = family.name
	}
	raw, ok := new(big.Int).SetString(family.coverage.Raw, 10)
	infeasible, ok2 := new(big.Int).SetString(family.coverage.Infeasible, 10)
	if ok && ok2 {
		rest := raw.Sub(raw, infeasible)
		rest.Sub(rest, big.NewInt(int64(family.used)))
		if rest.Sign() > 0 {
			p.NotPlanned = rest.String()
		}
	}
	others := map[string]bool{}
	stored := map[string]bool{}
	for _, page := range st.Pages() {
		stored[page.Path] = true
		shows := false
		for _, c := range page.Obs.Components {
			if c.Family == cc.family {
				shows = true
			} else {
				others[c.Family] = true
			}
		}
		if shows {
			p.RoutesWithComponent++
		}
	}
	for _, path := range paths {
		if !stored[path] {
			p.RoutesWithComponent++ // a start page the store does not hold yet
		}
	}
	if !cc.free {
		p.OtherComponents = len(others)
	}
	return p
}

// storedComponentPlan plans a family from the stored readings of the routes
// a crawl would read: no browser. It is nil when those readings have no
// CSS states for the family (a crawl without states, or a new page).
func storedComponentPlan(st *designlib.Store, cc *componentCrawl) (*designlib.CrawlPlan, error) {
	var routes []string
	var latest time.Time
	for _, p := range st.Pages() {
		if slices.Contains(cc.paths, p.Path) {
			routes = append(routes, p.Route)
			if p.VisitedAt.After(latest) {
				latest = p.VisitedAt
			}
		}
	}
	if len(routes) != len(cc.paths) {
		return nil, errors.New("a start page is not in the store yet")
	}
	states, components := st.RenderInputsFor(routes)
	at := slices.IndexFunc(components, func(c designlib.Component) bool { return c.Family == cc.family })
	if at < 0 {
		return nil, errors.New("no stored CSS reading of the component")
	}
	component := stampProbes(components[at], cc.previous)
	room := cc.budget()
	plan, _ := reserveStatesWithin(renderSummary{states, []designlib.Component{component}}, nil, room, room)
	if len(plan.families) == 0 {
		return nil, errors.New("no example to plan")
	}
	p := componentPlanOf(cc, plan.families[0], cc.paths, st, "last crawl", latest)
	return &p, nil
}

// stampProbes restores, for a plan from stored readings, the probe
// eligibility only a live reading supplies (it is never stored): what the
// last render scheduled for each variant says whether it was a native
// control, an interactive one or neither. It sizes a plan, never a render.
func stampProbes(component designlib.Component, g *designlib.StateGraph) designlib.Component {
	if g == nil {
		return component
	}
	component.Variants = slices.Clone(component.Variants)
	for i := range component.Variants {
		v := &component.Variants[i]
		seen, focus, disabled := false, false, false
		for _, e := range g.Evidence {
			if e.Example.Family != component.Family || e.Example.BaseFP != v.FP || e.Origin != "rendered" {
				continue
			}
			seen = true
			if len(e.Assignment) == 1 {
				focus = focus || e.Assignment[0] == designlib.StatePair(keyboardID, "on")
				disabled = disabled || e.Assignment[0] == designlib.StatePair(disabledID, "on")
			}
		}
		switch {
		case !seen:
		case disabled:
			v.Tag, v.Inactive = "button", false
		case focus:
			v.Tag, v.Interactive, v.Inactive = "a", true, false
		default:
			v.Inactive = true
		}
	}
	return component
}

// planWire is the plan as DESIGNLIB answers it.
func planWire(p designlib.CrawlPlan) map[string]any {
	out := map[string]any{"family": p.Family, "name": p.Name, "states": p.States, "variants": p.Variants,
		"routes": p.Routes, "routes_with_component": p.RoutesWithComponent, "basis": p.Basis, "other_components": p.OtherComponents}
	if !p.BasisAt.IsZero() {
		out["basis_at"] = p.BasisAt.UTC().Format(time.RFC3339)
	}
	putCount(out, "not_planned", p.NotPlanned)
	return out
}

// componentResult is what a finished component crawl published.
func componentResult(g *designlib.StateGraph, family, name string) map[string]any {
	out := map[string]any{"family": family, "name": name}
	if g == nil {
		return out
	}
	out["graph_id"] = g.ID
	if r, ok := g.Refreshed[family]; ok {
		out["refreshed_at"] = r.At.UTC().Format(time.RFC3339)
		out["routes"], out["seconds"] = r.Routes, r.Seconds
	}
	if c := g.Skipped[family]; c != nil {
		out["states"], out["pure"] = c.Planned, c.RenderedPure
	}
	return out
}

// appResult is what a finished whole crawl published.
func appResult(st *designlib.Store, rec designlib.Crawl) map[string]any {
	out := map[string]any{"routes": rec.Visited, "seconds": int(rec.EndedAt.Sub(rec.StartedAt).Seconds())}
	// Not the results an earlier crawl left.
	if g := st.StateGraph(); g != nil && !rec.StatesKept && !g.RenderedAt.Before(rec.StartedAt) {
		states, pure := 0, 0
		for _, c := range g.Skipped {
			states += c.Planned
			pure += c.RenderedPure
		}
		out["graph_id"], out["states"], out["pure"] = g.ID, states, pure
	}
	return out
}

// componentError says how a component crawl ended without publishing.
func componentError(ctx context.Context, err error, budget crawl.Budget) string {
	switch cause := context.Cause(ctx); {
	case errors.Is(cause, context.Canceled):
		return "the crawl was stopped before it finished"
	case errors.Is(cause, context.DeadlineExceeded) || errors.Is(err, context.DeadlineExceeded):
		return fmt.Sprintf("the crawl ran out of time (%d s); pass a larger timeout_seconds", int(budget.Timeout.Seconds()))
	case cause != nil:
		return cause.Error()
	}
	return err.Error()
}

// refreshedList names the families a component crawl rendered since the
// last whole crawl, for STATUS and STATES.
func refreshedList(g *designlib.StateGraph, sum *designlib.Summary) []map[string]any {
	out := []map[string]any{}
	if g == nil {
		return out
	}
	names := map[string]string{}
	for _, c := range sum.Components {
		names[c.Family] = c.Name
	}
	for _, family := range slices.Sorted(func(yield func(string) bool) {
		for id := range g.Refreshed {
			if !yield(id) {
				return
			}
		}
	}) {
		r := g.Refreshed[family]
		name := names[family]
		if name == "" {
			name = r.Name
		}
		out = append(out, map[string]any{"family": family, "name": name, "at": r.At.UTC().Format(time.RFC3339)})
	}
	return out
}
