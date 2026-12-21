package daemon

import (
	"fmt"
	"math/big"
	"slices"
	"testing"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/stretchr/testify/require"
)

const testFamily = "abcd1234"

func plannerInput(dimensions ...designlib.Dimension) renderSummary {
	variant := designlib.VariantStates{FP: testFamily, Examples: 1, Dims: dimensions}
	family := designlib.FamilyStates{Family: testFamily, Dims: dimensions, Variants: []designlib.VariantStates{variant}}
	example := designlib.Variant{FP: testFamily, Example: designlib.Example{Route: "/", Sel: "#save"}}
	return renderSummary{states: designlib.StatesSummary{Families: []designlib.FamilyStates{family}}, components: []designlib.Component{{Kind: "button", Family: testFamily, Variants: []designlib.Variant{example}}}}
}

func flagDimension(name string) designlib.Dimension {
	return designlib.Dimension{Anchor: "self", Kind: "class", ID: "self.class." + name, Values: []string{"off", "on"}, Confidence: "high"}
}

func compoundInput() renderSummary {
	input := plannerInput(flagDimension("is-loading"), designlib.Dimension{Anchor: "self", Kind: "pseudo", ID: "self.pseudo.hover", Values: []string{"off", "on"}})
	input.states.Families[0].Variants[0].Witnesses = []designlib.StateWitness{{
		Selector: ".btn.is-loading:hover", Confidence: "high", All: []designlib.StateAssignment{{ID: "self.class.is-loading", Value: "on"}, {ID: "self.pseudo.hover", Value: "on"}},
	}}
	return input
}

func assignments(plan statePlan) []designlib.Assignment {
	var result []designlib.Assignment
	for _, bundle := range plan.bundles {
		for _, state := range bundle.states {
			result = append(result, state.assignment)
		}
	}
	return result
}

func TestStates_WitnessHasPartner(t *testing.T) {
	input := compoundInput()
	variant := &input.states.Families[0].Variants[0]
	variant.Witnesses = append(variant.Witnesses, variant.Witnesses[0])
	plan := planStates(input, nil)
	planned := assignments(plan)
	require.Contains(t, planned, designlib.NewAssignment("self.class.is-loading=on"))
	require.Contains(t, planned, designlib.NewAssignment("self.class.is-loading=on", "self.pseudo.hover=on"))
	require.Equal(t, 4, plan.families[0].coverage.Pairs.Covered)
	require.Len(t, planned, 9)
}

func TestStates_RepeatedRoutesKeepCapturesAndWitness(t *testing.T) {
	input := compoundInput()
	component := &input.components[0]
	for index := range 15 {
		repeated := component.Variants[0]
		repeated.Example.Route = fmt.Sprintf("/page-%02d", index)
		repeated.States = map[string]designlib.Style{"hover": {Color: "red"}}
		component.Variants = append(component.Variants, repeated)
	}
	slices.Reverse(component.Variants)
	plan := planStates(input, nil)
	require.Len(t, plan.bundles, 9)
	require.Equal(t, "/", plan.bundles[0].example.Route)
	graph := refusedPlan(t, plan)
	counts := graph.Skipped[testFamily]
	require.Equal(t, 1, counts.Examples)
	require.Equal(t, 15, counts.Captured)
	require.Empty(t, counts.RulesWithoutWitness)
	require.Equal(t, "/page-14", graph.Evidence[len(graph.Evidence)-1].Example.Route)
}

func TestStates_ProbesWithoutRules(t *testing.T) {
	input := plannerInput()
	planned := assignments(planStates(input, nil))
	require.Len(t, planned, 7)
	for _, pair := range []string{"self.keyboard-focus=on", "self.pseudo.disabled=on", "self.attr.aria-disabled==true"} {
		require.Contains(t, planned, designlib.NewAssignment(pair))
	}
	input.components[0].Variants[0].Tag = "a"
	require.NotContains(t, assignments(planStates(input, nil)), designlib.NewAssignment("self.pseudo.disabled=on"))
	input.components[0].Kind = "card"
	input.components[0].Variants[0].Interactive = interactiveRole("switch")
	planned = assignments(planStates(input, nil))
	require.NotContains(t, planned, designlib.NewAssignment("self.pseudo.disabled=on"))
	require.Contains(t, planned, designlib.NewAssignment("self.attr.aria-disabled==true"))
}

func TestStates_InteractiveProbesRequireInteractiveExample(t *testing.T) {
	input := plannerInput()
	input.components[0].Kind = "card"
	plan := planStates(input, nil)
	require.Equal(t, []designlib.Assignment{designlib.NewAssignment()}, assignments(plan))
	require.Equal(t, 1, plan.families[0].coverage.NotApplicable)
	input.components[0].Variants[0].Tag = "button"
	input.components[0].Variants[0].Inactive = true
	require.Equal(t, []designlib.Assignment{designlib.NewAssignment()}, assignments(planStates(input, nil)))
	input.components[0].Variants[0].Inactive = false
	input.components[0].Variants[0].Tag = "div"
	input.components[0].Variants[0].Interactive = true
	require.Equal(t, []designlib.Assignment{
		designlib.NewAssignment(), designlib.NewAssignment("self.keyboard-focus=on"), designlib.NewAssignment("self.pseudo.hover=on"), designlib.NewAssignment("self.attr.aria-disabled==true"), designlib.NewAssignment("media.forced-colors=active"), designlib.NewAssignment("self.keyboard-focus=on", "media.forced-colors=active"),
	}, assignments(planStates(input, nil)))
}

func TestStates_BundleAllOrNothing(t *testing.T) {
	input := compoundInput()
	family := prepareFamily(input.components[0], input.states.Families[0], input.states, nil)
	remaining := 5
	for _, bundle := range family.mandatory {
		family.admit(bundle, &remaining)
	}
	require.Equal(t, 0, remaining)
	require.Len(t, family.examples[0].states, 5)
	require.False(t, family.rules[".btn.is-loading:hover"])
	remaining = 2
	require.True(t, family.admit(family.mandatory[len(family.mandatory)-1], &remaining))
	require.Zero(t, remaining)
}

func manyFamilies() renderSummary {
	var result renderSummary
	for index := range 105 {
		input := compoundInput()
		id := fmt.Sprintf("%08x", index)
		input.components[0].Family = id
		input.states.Families[0].Family = id
		result.components = append(result.components, input.components...)
		result.states.Families = append(result.states.Families, input.states.Families...)
	}
	return result
}

func TestStates_AllocationDeterministic(t *testing.T) {
	input := manyFamilies()
	input.states.Families[0].Variants[0].Witnesses = nil
	plan := planStates(input, nil)
	require.Equal(t, "00000001", plan.bundles[0].example.Family)
	slices.Reverse(input.states.Families)
	slices.Reverse(input.components)
	require.Equal(t, plan, planStates(input, nil))
}

func refusedPlan(t *testing.T, plan statePlan) *designlib.StateGraph {
	t.Helper()
	graph := designlib.NewStateGraph()
	for _, bundle := range plan.bundles {
		for _, state := range bundle.states {
			graph.Add(designlib.Evidence{Example: bundle.example, Assignment: state.assignment, Key: state.assignment.LogicalKey(), Render: "not_rendered: needs setup", Origin: "rendered", Reachable: "unknown"})
		}
	}
	require.NoError(t, plan.finish(graph))
	return graph
}

func TestStates_FamiliesBeyondBudgetNamed(t *testing.T) {
	graph := refusedPlan(t, planStates(manyFamilies(), nil))
	require.Len(t, graph.Evidence, 600)
	require.Len(t, graph.BeyondBudget, 5)
	for _, c := range graph.Skipped {
		if c.Planned > 0 {
			require.Zero(t, c.SinglesOmitted)
			require.Equal(t, 6, c.Planned)
		} else {
			require.Equal(t, 5, c.SinglesOmitted)
		}
	}
	for _, family := range graph.BeyondBudget {
		require.Zero(t, graph.Skipped[family].Planned)
		require.Equal(t, 1, graph.Skipped[family].UnplannedWitnesses)
		require.Equal(t, []string{".btn.is-loading:hover"}, graph.Skipped[family].RulesWithoutWitness)
	}
}

func TestStates_SkippedIdentitiesHold(t *testing.T) {
	dimensions := []designlib.Dimension{flagDimension("sm"), flagDimension("lg"), flagDimension("red"), flagDimension("blue")}
	for index := range 20 {
		dimension := designlib.Dimension{ID: fmt.Sprintf("self.attr.data-%d", index), Kind: "attr-value", Anchor: "self", Values: []string{"absent"}}
		for value := range 15 {
			dimension.Values = append(dimension.Values, fmt.Sprintf("=%d", value))
		}
		dimensions = append(dimensions, dimension)
	}
	input := plannerInput(dimensions...)
	input.states.Exclusive = [][]string{{"sm", "lg"}, {"red", "blue"}}
	plan := planStates(input, nil)
	graph := refusedPlan(t, plan)
	counts := graph.Skipped[testFamily]
	require.NoError(t, counts.CheckIdentities())
	require.Equal(t, new(big.Int).Lsh(big.NewInt(1), 89).String(), counts.Raw)
	require.Equal(t, new(big.Int).Lsh(big.NewInt(7), 85).String(), counts.Infeasible)
	require.Equal(t, designlib.MaxFamilyEvidence, counts.Planned)
	for _, record := range graph.Evidence {
		require.False(t, record.Assignment.Value("self.class.sm") == "on" && record.Assignment.Value("self.class.lg") == "on")
	}
	counts.NotPlanned = "0"
	require.Error(t, counts.CheckIdentities())
	counts.RenderedPure++
	require.ErrorContains(t, counts.CheckIdentities(), "outcomes")
}

func TestStates_ModelTuplesNotCombined(t *testing.T) {
	input := plannerInput(flagDimension("left"), flagDimension("right"))
	binding := &stateBinding{tuples: [][]designlib.StateAssignment{
		{{ID: "self.class.left", Value: "on"}, {ID: "self.class.right", Value: "off"}},
		{{ID: "self.class.left", Value: "off"}, {ID: "self.class.right", Value: "on"}},
	}}
	graph := refusedPlan(t, planStates(input, map[string]*stateBinding{testFamily: binding}))
	models := 0
	for _, record := range graph.Evidence {
		if record.Assignment.Value("self.class.left") == "base" {
			continue
		}
		require.Equal(t, "model", record.Reachable)
		require.NotEqual(t, record.Assignment.Value("self.class.left"), record.Assignment.Value("self.class.right"))
		models++
	}
	require.Equal(t, 4, models)
}

func TestStates_CaptureWinsAndKeepsUnknown(t *testing.T) {
	input := plannerInput()
	input.components[0].Variants[0].States = map[string]designlib.Style{"hover": {Color: "red"}}
	binding := &stateBinding{exhaustive: map[string]bool{"self.pseudo.hover": true}}
	graph := refusedPlan(t, planStates(input, map[string]*stateBinding{testFamily: binding}))
	record := graph.Evidence[len(graph.Evidence)-1]
	require.Equal(t, "captured", record.Reachable)
	require.Equal(t, "red", record.CapturedStyle.Color)
	require.Equal(t, "unknown", record.Assignment.Value(keyboardID))
	require.Equal(t, 7, graph.Skipped[testFamily].Planned)
}

func TestStates_NonExhaustiveStaysUnknown(t *testing.T) {
	binding := &stateBinding{exhaustive: map[string]bool{"self.class.pending": false}}
	record := designlib.Evidence{Assignment: designlib.NewAssignment("self.class.pending=on")}
	require.Equal(t, "unknown", binding.reachable(record))
	binding.exhaustive["self.class.pending"] = true
	require.Equal(t, "not-in-model", binding.reachable(record))
}

func TestStates_PairwisePrunesOpposites(t *testing.T) {
	dimensions := []designlib.Dimension{}
	for _, name := range []string{"enabled", "disabled", "focus", "hover"} {
		dimensions = append(dimensions, designlib.Dimension{ID: "self.pseudo." + name, Kind: "pseudo", Anchor: "self", Values: []string{"off", "on"}})
	}
	plan := planStates(plannerInput(dimensions...), nil)
	for _, assignment := range assignments(plan) {
		require.False(t, assignment.Value("self.pseudo.enabled") == "on" && assignment.Value(disabledID) == "on")
	}
	require.Equal(t, designlib.PairCoverage{Covered: 23, Total: 23}, plan.families[0].coverage.Pairs)
}

func TestStates_WitnessOrderAndExclusivity(t *testing.T) {
	input := compoundInput()
	input.states.Exclusive = [][]string{{"is-loading", "done"}}
	variant := &input.states.Families[0].Variants[0]
	variant.Dims = append(variant.Dims, flagDimension("done"))
	variant.Witnesses = append(variant.Witnesses,
		designlib.StateWitness{Confidence: "high", Selector: ".btn.done", Rule: 1, All: []designlib.StateAssignment{{ID: "self.class.done", Value: "on"}}},
		designlib.StateWitness{Confidence: "high", Selector: ".btn.done.is-loading", Rule: 2, All: []designlib.StateAssignment{{ID: "self.class.done", Value: "on"}, {ID: "self.class.is-loading", Value: "on"}}})
	input.states.RuleKeys = []string{"hover", "done", "invalid"}
	input.states.RuleOrder = map[string]int{"hover": 2, "done": 0, "invalid": 1}
	plan := planStates(input, nil)
	require.Equal(t, ".btn.is-loading:hover", plan.bundles[7].states[0].witness.Selector)
	graph := refusedPlan(t, plan)
	require.Equal(t, 1, graph.Skipped[testFamily].UnplannedWitnesses)
	require.Equal(t, []string{".btn.done.is-loading"}, graph.Skipped[testFamily].RulesWithoutWitness)
}

func TestStates_PlannerInvalidWitness(t *testing.T) {
	input := compoundInput()
	variant := &input.states.Families[0].Variants[0]
	truncated := variant.Witnesses[0]
	truncated.At = []string{"@media (width > 100px)"}
	truncated.AtTruncated = true
	variant.Witnesses = append(variant.Witnesses, truncated)
	plan := planStates(input, nil)
	graph := refusedPlan(t, plan)
	counts := graph.Skipped[testFamily]
	require.Equal(t, 1, counts.InvalidWitnesses)
	require.Equal(t, []string{"@media (width > 100px) .btn.is-loading:hover"}, counts.RulesWithoutWitness)
	require.Equal(t, assignments(planStates(compoundInput(), nil)), assignments(plan))
	require.NoError(t, counts.CheckIdentities())
}

func TestStates_ExistingModifierDoesNotSpendRenderBudget(t *testing.T) {
	example := designlib.ExampleIdentity{Family: testFamily, Selector: "#save"}
	f := familyPlan{
		examples:  []Bundle{{example: example}},
		variants:  map[designlib.ExampleIdentity]designlib.Variant{example: {Classes: []string{"btn", "btn--danger"}}},
		scheduled: map[renderKey]int{},
		groups:    [][]string{{"btn--danger", "btn--ghost"}},
	}
	remaining := 2
	add := func(pairs ...string) bool {
		return f.admit(stateBundle{states: []renderState{{assignment: designlib.NewAssignment(pairs...)}, {assignment: designlib.NewAssignment()}}}, &remaining)
	}
	require.False(t, add("self.class.btn--ghost=on", "self.pseudo.hover=on"))
	require.Equal(t, 2, remaining)
	require.Empty(t, f.scheduled)
	require.True(t, add("self.class.btn--danger=off", "self.class.btn--ghost=on"))
	require.Zero(t, remaining)
}

func TestFinding_OnlyOriginalSubjectsCountForMissingAncestor(t *testing.T) {
	const label = ".card .btn--link:hover"
	w := designlib.StateWitness{Selector: label, Requires: "needs ancestor .card", SubjectClasses: []string{"btn--link"}, All: []designlib.StateAssignment{{ID: "self.pseudo.hover", Value: "on"}}}
	f := &familyPlan{variants: map[designlib.ExampleIdentity]designlib.Variant{}, coverage: designlib.StateCoverage{Checks: &designlib.StateChecks{}}}
	a := familyAudit{family: f}
	for i, name := range []string{"link", "ordinary", "other-link", "other-ordinary"} {
		x := designlib.ExampleIdentity{Selector: "#" + name, Route: "/"}
		v := designlib.Variant{Candidates: map[string]bool{w.Candidate: true}, Label: name, Classes: []string{"btn"}}
		if i%2 == 0 {
			v.Classes = append(v.Classes, "btn--link")
		}
		f.variants[x] = v
		f.identities = append(f.identities, x)
		if i > 1 {
			continue
		}
		f.examples = append(f.examples, Bundle{example: x})
		e := designlib.Evidence{Example: x, Origin: "rendered", Render: "not_rendered: needs ancestor .card"}
		if i == 1 {
			w.All = append([]designlib.StateAssignment{{ID: "self.class.btn--link", Value: "on"}}, w.All...)
			e.Render = "pure"
			e.MatchedRules = []designlib.MatchedRule{{Selector: label}}
		}
		e.Assignment = assignmentOf(w.All)
		a.records = append(a.records, e)
		f.witnesses = append(f.witnesses, orderedWitness{witness: w, example: i, label: label})
	}
	var got []designlib.Finding
	a.rules(func(f designlib.Finding) { got = append(got, f) })
	require.Len(t, got, 1)
	require.Equal(t, "no_match", got[0].Kind)
	require.Equal(t, []int{0}, got[0].Evidence)
	require.Equal(t, []string{"other-link (/)"}, got[0].Untested.Names)
}

func TestStates_CoreBeforeFocusDuplicatesAndModifiers(t *testing.T) {
	input := compoundInput()
	source := input.states.Families[0].Variants[0]
	source.Dims = append(source.Dims, designlib.Dimension{Anchor: "self", ID: "self.pseudo.focus", Kind: "pseudo", Values: []string{"on"}})
	source.Witnesses = append(source.Witnesses, designlib.StateWitness{Selector: ".btn:focus", Confidence: "high", All: []designlib.StateAssignment{{ID: "self.pseudo.focus", Value: "on"}}})
	input.states.Families[0].Variants = nil
	example := input.components[0].Variants[0]
	input.components[0].Variants = nil
	for i := range 20 {
		example.FP = fmt.Sprintf("%08x", i+1)
		example.Example.Sel = "#button-" + example.FP
		source.FP = example.FP
		input.components[0].Variants = append(input.components[0].Variants, example)
		input.states.Families[0].Variants = append(input.states.Families[0].Variants, source)
	}
	plan := planStates(input, nil)
	graph := refusedPlan(t, plan)
	counts := graph.Skipped[testFamily]
	require.Zero(t, counts.SinglesOmitted)
	require.Equal(t, designlib.MaxFamilyEvidence, counts.Planned)
	require.Equal(t, "2412", counts.SyntheticOmitted)
	require.Equal(t, "20", counts.OtherOmitted())
	for _, b := range plan.families[0].examples {
		for _, pair := range []string{"self.keyboard-focus=on", "self.pseudo.hover=on", "self.pseudo.disabled=on", "self.attr.aria-disabled==true", "media.forced-colors=active"} {
			require.True(t, slices.ContainsFunc(b.states, func(s renderState) bool { return slices.Equal(s.assignment, designlib.NewAssignment(pair)) }), pair)
		}
	}
}

func TestStates_RecheckPairRequiresCurrentDomains(t *testing.T) {
	input := compoundInput()
	family := prepareFamily(input.components[0], input.states.Families[0], input.states, nil)
	remaining := 2
	require.False(t, family.replayPair(0, designlib.NewAssignment("self.pseudo.hover=on", "self.class.absent=on"), &remaining))
	require.True(t, family.replayPair(0, designlib.NewAssignment("self.pseudo.hover=on", "self.class.is-loading=on"), &remaining))
	require.Equal(t, 1, remaining)
	require.Equal(t, "pairwise", family.examples[0].states[0].intent)
}

func TestStates_RecheckRemovalIncludesOnlyMatchingPartner(t *testing.T) {
	input := compoundInput()
	f := prepareFamily(input.components[0], input.states.Families[0], input.states, nil)
	match := designlib.NewAssignment("self.class.is-loading=on", "self.pseudo.hover=on")
	partner := designlib.NewAssignment("self.class.is-loading=on")
	want := map[string]bool{match.Canonical(): true}
	check := designRecheck{wanted: map[designlib.ExampleIdentity]map[string]bool{f.examples[0].example: want}}
	check.includeRemovalPartners(f)
	require.Len(t, want, 1)
	check.removals = map[string]map[string]bool{".btn.is-loading:hover": {"color: red": true}}
	check.includeRemovalPartners(f)
	require.True(t, want[partner.Canonical()])
	require.Len(t, want, 2)
}
