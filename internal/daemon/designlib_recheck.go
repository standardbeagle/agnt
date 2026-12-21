package daemon

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"

	"github.com/standardbeagle/agnt/internal/coverage/crawl"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

// A stored record selects work, never a browser action. Re-read the route
// through the normal guard, then admit only freshly extracted interventions.
type designRecheck struct {
	ids      []string
	families map[string]int
	removals map[string]map[string]bool
	previous *designlib.StateGraph
	paths    []string
	wanted   map[designlib.ExampleIdentity]map[string]bool
}

func selectRecheck(st *designlib.Store, query designQuery) (*designRecheck, error) {
	g := st.StateGraph()
	if g == nil {
		return nil, errors.New("crawl with states enabled before rechecking")
	}
	if query.Family != "" {
		family, err := resolveDesignFamily(st.Summary(), g, query.Family)
		if err != nil {
			return nil, err
		}
		var targets []string
		for _, f := range g.Findings[family] {
			if len(f.Evidence) > 0 && !slices.Contains(targets, f.ID) {
				targets = append(targets, f.ID)
			}
		}
		if len(targets) == 0 {
			return nil, fmt.Errorf("no active findings with render evidence for family %q", query.Family)
		}
		if len(targets) > designlib.MaxFamilyEvidence {
			return nil, fmt.Errorf("more than %d active findings, recheck by ID in batches", designlib.MaxFamilyEvidence)
		}
		query.Finding = targets
	}
	ids, err := designlib.FindingIDs(query.Finding)
	if err != nil {
		return nil, err
	}
	found := map[string]bool{}
	check := &designRecheck{ids: ids, families: map[string]int{}, previous: g, wanted: map[designlib.ExampleIdentity]map[string]bool{}}
	paths := map[string]bool{}
	for family, list := range g.Findings {
		for _, f := range list {
			if !slices.Contains(ids, f.ID) || len(f.Evidence) == 0 {
				continue
			}
			found[f.ID] = true
			if f.Kind == "declaration_no_effect" {
				if check.removals == nil {
					check.removals = map[string]map[string]bool{}
				}
				if check.removals[f.Rule] == nil {
					check.removals[f.Rule] = map[string]bool{}
				}
				check.removals[f.Rule][f.Declaration] = true
			}
			rows, _ := g.FamilyEvidence(family)
			for _, i := range f.Evidence {
				e := rows[i]
				if check.wanted[e.Example] == nil {
					check.families[family]++
					check.wanted[e.Example] = map[string]bool{designlib.NewAssignment().Canonical(): true}
				}
				check.wanted[e.Example][e.Assignment.Canonical()] = true
			}
		}
	}
	if len(check.wanted) == 0 || len(found) != len(ids) {
		return nil, errors.New("no active finding with render evidence for this ID, read states for current findings")
	}
	for _, page := range st.Pages() {
		for x := range check.wanted {
			if x.Route == page.Route {
				if why := crawl.SkipReason(page.Path); why != "" {
					return nil, fmt.Errorf("cannot recheck route (%s)", why)
				}
				paths[page.Path] = true
			}
		}
	}
	if len(paths) == 0 {
		return nil, errors.New("finding routes unavailable, crawl again")
	}
	check.paths = slices.Sorted(maps.Keys(paths))
	return check, nil
}

func (check *designRecheck) run(ctx context.Context, v *designVisitor, guard *crawlGuard, st *designlib.Store, shots bool) error {
	for _, path := range check.paths {
		if _, err := v.Visit(ctx, path); err != nil {
			return fmt.Errorf("rechecking %s: %w", path, err)
		}
		v.state.mu.Lock()
		v.state.visited++
		v.state.mu.Unlock()
	}
	states, components := v.store.RenderInputs()
	extracted := map[string]designlib.FamilyStates{}
	for _, f := range states.Families {
		extracted[f.Family] = f
	}
	plan := statePlan{}
	remaining := designlib.MaxEvidence
	for _, c := range components {
		if check.families[c.Family] == 0 {
			continue
		}
		c.Variants = slices.DeleteFunc(c.Variants, func(variant designlib.Variant) bool {
			x := variant.Example
			return check.wanted[designlib.ExampleIdentity{Family: c.Family, BaseFP: variant.FP, Selector: x.Sel, Route: x.Route, Persona: x.Persona, Fixture: x.Fixture}] == nil
		})
		family := prepareFamily(c, extracted[c.Family], states, nil)
		family.limit = designlib.MaxEvidence
		if len(family.examples) != check.families[c.Family] {
			break
		}
		family.captures = nil
		check.includeRemovalPartners(family)
		for _, bundle := range family.mandatory {
			// A witness bundle can contain an unrelated partner. Only replay
			// the requested members. Keep the original comparison order.
			for _, s := range bundle.states {
				if check.wanted[family.examples[bundle.example].example][s.assignment.Canonical()] {
					family.admit(stateBundle{example: bundle.example, states: []renderState{s}}, &remaining)
				}
			}
		}
		// A pairwise row may have no corresponding CSS witness. Rebuild
		// its assignment from the newly read independent domains only.
		for _, old := range check.previous.Evidence {
			if old.Intent != "pairwise" || !check.wanted[old.Example][old.Assignment.Canonical()] {
				continue
			}
			for i, b := range family.examples {
				if b.example == old.Example {
					family.replayPair(i, old.Assignment, &remaining)
				}
			}
		}
		for _, b := range family.examples {
			if len(b.states) != len(check.wanted[b.example]) {
				return errors.New("required CSS conditions changed, run a full crawl")
			}
		}
		plan.families = append(plan.families, family)
	}
	if len(plan.families) != len(check.families) {
		return errors.New("affected examples or their base styles changed, run a full crawl")
	}
	if len(check.removals) == 0 {
		remaining = 0
	}
	v.store, v.shots = st, shots
	if err := v.renderPlan(ctx, guard, plan, remaining, check); err != nil {
		return err
	}
	return st.Save()
}

func (family *familyPlan) replayPair(index int, assignment designlib.Assignment, remaining *int) bool {
	var parts []designlib.StateAssignment
	paths := map[string]designlib.ContextPath{}
	for _, dim := range family.independent {
		value := assignment.Value(dim.ID)
		if value == "base" || !slices.Contains(dim.Values, value) {
			continue
		}
		parts = append(parts, designlib.StateAssignment{ID: dim.ID, Value: value})
		if len(dim.Paths) > 0 {
			paths[dim.ID] = dim.Paths[0]
		}
	}
	state := family.synthetic("pairwise", parts, paths)
	return slices.Equal(state.assignment, assignment) && family.admit(stateBundle{example: index, states: []renderState{state}}, remaining)
}

// A declaration removal needs the rule's comparison partner even when
// only the measured matches were cited by the finding.
func (check *designRecheck) includeRemovalPartners(family *familyPlan) {
	if len(check.removals) == 0 {
		return
	}
	for _, bundle := range family.mandatory {
		if len(bundle.states) != 2 || check.removals[bundle.rule] == nil {
			continue
		}
		want := check.wanted[family.examples[bundle.example].example]
		if want[bundle.states[0].assignment.Canonical()] {
			want[bundle.states[1].assignment.Canonical()] = true
		}
	}
}
