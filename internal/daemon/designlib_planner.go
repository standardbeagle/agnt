package daemon

import (
	"cmp"
	"fmt"
	"maps"
	"math/big"
	"slices"
	"strings"
	"time"

	"github.com/chromedp/cdproto/accessibility"
	"github.com/chromedp/cdproto/cdp"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

const (
	hoverID        = "self.pseudo.hover"
	keyboardID     = "self.keyboard-focus"
	disabledID     = "self.pseudo.disabled"
	ariaDisabledID = "self.attr.aria-disabled"
	forcedID       = "media.forced-colors"
)

func interactiveRole(role string) bool {
	for _, token := range strings.Fields(strings.ToLower(role)) {
		switch token {
		case "button", "checkbox", "combobox", "grid", "gridcell", "link", "listbox", "menu", "menubar", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "radio", "radiogroup", "scrollbar", "searchbox", "slider", "spinbutton", "switch", "tab", "tablist", "textbox", "tree", "treegrid", "treeitem":
			return true
		}
	}
	return false
}

// Read both signals in the disposable context before forcing any state.
func (page *renderPage) keyboardProbe() string {
	var tabIndex int
	if page.evaluate(`renderState.element.matches(':disabled') || renderState.element.closest('[inert],[hidden]') ? -1 : renderState.element.tabIndex`, &tabIndex) != nil {
		return "tab index unavailable"
	}
	// Read only the properties in the S0 contract. Chrome can return
	// ignored reasons and role properties newer than the CDP enum tables.
	var tree struct {
		Nodes []struct {
			Properties []struct {
				Name  string `json:"name"`
				Value struct {
					Value any `json:"value"`
				} `json:"value"`
			} `json:"properties"`
		} `json:"nodes"`
	}
	request := accessibility.GetPartialAXTree().WithNodeID(page.node).WithFetchRelatives(false)
	if err := cdp.Execute(page.ctx, accessibility.CommandGetPartialAXTree, request, &tree); err != nil {
		// A descendant of a closed disclosure may have no AX object.
		var hidden bool
		if page.evaluate("renderState.element.getClientRects().length === 0", &hidden) == nil && hidden {
			return "not keyboard-reachable"
		}
		return "accessibility tree unavailable"
	}
	if tabIndex >= 0 && len(tree.Nodes) > 0 {
		for _, property := range tree.Nodes[0].Properties {
			if property.Name == "focusable" && property.Value.Value == true {
				return ""
			}
		}
	}
	return "not keyboard-reachable"
}

// C2 supplies entire tuples. Never turn their columns into independent
// dimensions, even for a non-exhaustive binding.
type stateBinding struct {
	tuples     [][]designlib.StateAssignment
	exhaustive map[string]bool
	exclusive  [][]string
}

func (binding *stateBinding) reachable(record designlib.Evidence) string {
	if record.Origin == "captured" {
		return "captured"
	}
	if binding == nil {
		return "unknown"
	}
	for _, tuple := range binding.tuples {
		match := true
		for _, part := range tuple {
			if record.Assignment.Value(part.ID) != part.Value {
				match = false
				break
			}
		}
		if !match {
			continue
		}
		for _, pair := range record.Assignment {
			if strings.HasPrefix(pair, "self.pseudo.") || strings.HasPrefix(pair, keyboardID+"=") {
				continue
			}
			if !slices.ContainsFunc(tuple, func(part designlib.StateAssignment) bool { return designlib.StatePair(part.ID, part.Value) == pair }) {
				match = false
				break
			}
		}
		if match {
			return "model"
		}
	}
	for id, exhaustive := range binding.exhaustive {
		value := record.Assignment.Value(id)
		if !exhaustive || value == "base" || value == "unknown" {
			continue
		}
		if !slices.ContainsFunc(binding.tuples, func(tuple []designlib.StateAssignment) bool {
			return slices.Contains(tuple, designlib.StateAssignment{ID: id, Value: value})
		}) {
			return "not-in-model"
		}
	}
	return "unknown"
}

type statePlan struct {
	families     []*familyPlan
	bundles      []Bundle
	beyondBudget []string
}

type familyPlan struct {
	id          string
	dimensions  []designlib.Dimension
	examples    []Bundle
	captures    []designlib.Evidence
	binding     *stateBinding
	groups      [][]string
	core        int
	mandatory   []stateBundle
	model       []stateBundle
	witnesses   []orderedWitness
	identities  []designlib.ExampleIdentity
	variants    map[designlib.ExampleIdentity]designlib.Variant
	name        string
	coverage    designlib.StateCoverage
	limit       int
	used        int
	scheduled   map[renderKey]int
	rules       map[string]bool
	independent []designlib.Dimension
	timeLeft    time.Duration
}

type renderKey struct {
	example    int
	assignment string
}

type stateBundle struct {
	example int
	states  []renderState
	rule    string
}

type orderedWitness struct {
	ruleKey     string
	example     int
	witness     designlib.StateWitness
	label       string
	interactive bool
	order       int
}

func (family *familyPlan) cap() int {
	if family.limit > 0 {
		return family.limit
	}
	return designlib.MaxFamilyEvidence
}

func planStates(summary renderSummary, bindings map[string]*stateBinding) statePlan {
	result, _ := reserveStates(summary, bindings)
	for _, family := range result.families {
		family.timeLeft = 0
		for _, example := range family.examples {
			for _, state := range example.states {
				single := example
				single.states = []renderState{state}
				result.bundles = append(result.bundles, single)
			}
		}
	}
	return result
}

func reserveStates(summary renderSummary, bindings map[string]*stateBinding) (statePlan, int) {
	return reserveStatesWithin(summary, bindings, designlib.MaxEvidence, designlib.MaxFamilyEvidence)
}

// reserveStatesWithin plans with budget total checks and familyLimit per
// component. A full crawl caps each component at MaxFamilyEvidence; a
// one-component crawl uses the remaining library room for both.
func reserveStatesWithin(summary renderSummary, bindings map[string]*stateBinding, budget, familyLimit int) (statePlan, int) {
	var result statePlan
	byFamily := map[string]designlib.FamilyStates{}
	for _, family := range summary.states.Families {
		byFamily[family.Family] = family
	}
	perFamily := min(familyLimit, budget)
	for _, component := range summary.components {
		family := prepareFamily(component, byFamily[component.Family], summary.states, bindings[component.Family])
		if len(family.examples) > 0 {
			family.limit = perFamily
			family.coverage.CheckBudget = perFamily
			result.families = append(result.families, family)
		}
	}
	slices.SortFunc(result.families, func(left, right *familyPlan) int {
		return cmp.Or(cmp.Compare(len(right.mandatory), len(left.mandatory)), strings.Compare(left.id, right.id))
	})
	// Reserve mandatory work across the whole crawl before optional work
	// can consume a later family's base. Charge only newly admitted renders.
	remaining := budget
	// Across families, reserve every real base and applicable single probe
	// before forced-focus pairs, authored witnesses or generated combinations.
	for tier := range 2 {
		for _, family := range result.families {
			bundles := family.mandatory[:family.core]
			if tier == 1 {
				bundles = family.mandatory[family.core:]
			}
			started := time.Now()
			for _, bundle := range bundles {
				if time.Since(started) >= family.timeLeft {
					family.coverage.PlanningCut = true
					break
				}
				if family.admit(bundle, &remaining) && bundle.rule != "" {
					family.coverage.UnplannedWitnesses--
				}
			}
			family.timeLeft -= time.Since(started)
		}
	}
	for _, family := range result.families {
		if family.used == 0 && remaining == 0 {
			result.beyondBudget = append(result.beyondBudget, family.id)
		}
		for _, bundle := range family.mandatory[:family.core] {
			state := bundle.states[len(bundle.states)-1]
			if len(state.assignment) == 1 {
				if _, ok := family.scheduled[renderKey{bundle.example, state.assignment.Canonical()}]; !ok {
					family.coverage.SinglesOmitted++
					if family.coverage.OmittedByState == nil {
						family.coverage.OmittedByState = map[string]int{}
					}
					family.coverage.OmittedByState[designlib.StateLabel(state.assignment)]++
				}
			}
		}
		family.mandatory = nil
		for _, bundle := range family.model {
			family.admit(bundle, &remaining)
		}
	}
	// Reserve all state checks before any outcome-dependent declaration
	// experiments. A removal may only spend unused render slots.
	for _, family := range result.families {
		family.pairwise(&remaining)
	}
	return result, remaining
}

func prepareFamily(component designlib.Component, extracted designlib.FamilyStates, summary designlib.StatesSummary, binding *stateBinding) *familyPlan {
	deadline := time.Now().Add(2 * time.Second)
	family := &familyPlan{variants: map[designlib.ExampleIdentity]designlib.Variant{}, name: component.Name, id: component.Family, binding: binding, groups: summary.Exclusive, scheduled: map[renderKey]int{}, rules: map[string]bool{}}
	if binding != nil {
		family.coverage.ModelBound = true
		family.groups = append(slices.Clone(family.groups), binding.exclusive...)
	}
	variants := map[string]designlib.VariantStates{}
	for _, variant := range extracted.Variants {
		variants[variant.FP] = variant
	}
	examples := sortedVariants(component.Variants)
	domains := map[string]designlib.Dimension{}
	for _, dimension := range extracted.Dims {
		domains[dimension.ID] = dimension
	}
	var rules []orderedWitness
	seenVariants := map[string]bool{}
	var interactive []bool
	var disableable []bool
	for _, variant := range examples {
		source := variants[variant.FP]
		example := variant.Example
		if source.Examples < 1 || example.Sel == "" {
			continue
		}
		// Each variant has one render example, as in the library summary.
		// Repeated uses still supply captures with their own route identity.
		identity := designlib.ExampleIdentity{Family: component.Family, BaseFP: variant.FP, Route: example.Route, Selector: example.Sel, Persona: example.Persona, Fixture: example.Fixture}
		family.identities = append(family.identities, identity)
		family.variants[identity] = variant
		for _, name := range []string{"hover", "focus"} {
			if style, ok := variant.States[name]; ok {
				id := "self.pseudo." + name
				ensureDomain(domains, id, "self", "pseudo", "on")
				family.captures = append(family.captures, designlib.Evidence{
					Label: variant.Label, Example: identity, Origin: "captured", Render: "not_rendered: captured", CapturedStyle: &style,
					Assignment: designlib.NewAssignment(designlib.StatePair(id, "on")),
					Env:        designlib.Environment{ViewportW: designViewportW},
				})
			}
		}
		if seenVariants[variant.FP] {
			continue
		}
		seenVariants[variant.FP] = true
		native := component.Kind == "button" || component.Kind == "input"
		// A boxed link can have the same fingerprint as a button. Only
		// native form controls implement :disabled.
		if variant.Tag != "" {
			switch variant.Tag {
			case "button", "input", "select", "textarea", "option", "optgroup", "fieldset":
				native = true
			default:
				native = false
			}
		}
		disableable = append(disableable, native && !variant.Inactive)
		interactive = append(interactive, !variant.Inactive && (native || variant.Interactive || variant.Tag == "" && (component.Kind == "link" || component.Kind == "button")))
		index := len(family.examples)
		family.examples = append(family.examples, Bundle{label: variant.Label, example: identity, path: example.Path, style: variant.Style, baseline: variant.Baseline})
		family.mandatory = append(family.mandatory, stateBundle{example: index, states: []renderState{{assignment: designlib.NewAssignment()}}})
		for _, dimension := range source.Dims {
			if _, ok := domains[dimension.ID]; !ok {
				domains[dimension.ID] = dimension
			}
		}
		for _, witness := range source.Witnesses {
			if witness.Confidence != "high" && witness.Confidence != "medium" {
				continue
			}
			order := witness.Rule
			if order >= 0 && order < len(summary.RuleKeys) && summary.RuleOrder != nil {
				order = summary.RuleOrder[summary.RuleKeys[order]]
			}
			isInteractive := slices.ContainsFunc(witness.All, func(part designlib.StateAssignment) bool {
				if part.ID == keyboardID {
					return true
				}
				switch part.ID[strings.LastIndexByte(part.ID, '.')+1:] {
				case "hover", "focus", "focus-within", "focus-visible", "active":
					return strings.Contains(part.ID, ".pseudo.")
				}
				return false
			})
			// The same selector under different conditions names different rules.
			label := witness.Selector
			if len(witness.At) > 0 {
				label = strings.Join(witness.At, " ") + " " + label
			}
			label = designlib.StateText(label, designlib.MaxSelectorLen)
			rules = append(rules, orderedWitness{example: index, witness: witness, label: label, interactive: isInteractive, order: order})
			family.rules[label] = false
		}
	}
	if slices.Contains(interactive, true) {
		ensureDomain(domains, hoverID, "self", "pseudo", "on")
		ensureDomain(domains, keyboardID, "self", "keyboard-focus", "on")
		ensureDomain(domains, forcedID, "media", "media", "active")
		ensureDomain(domains, ariaDisabledID, "self", "attr-value", "=true")
	}
	if slices.Contains(disableable, true) {
		ensureDomain(domains, disabledID, "self", "pseudo", "on")
	}
	if binding != nil {
		for _, tuple := range binding.tuples {
			for _, part := range tuple {
				switch {
				case strings.HasPrefix(part.ID, "self.class."):
					ensureDomain(domains, part.ID, "self", "class", part.Value)
				case strings.HasPrefix(part.ID, "self.attr."):
					ensureDomain(domains, part.ID, "self", "attr-value", part.Value)
				}
			}
		}
	}
	family.inventory(domains, extracted.Dims, rules)
	family.probes(disableable, interactive)
	slices.SortStableFunc(rules, func(left, right orderedWitness) int {
		if left.witness.Confidence != right.witness.Confidence {
			if left.witness.Confidence == "high" {
				return -1
			}
			return 1
		}
		if left.interactive != right.interactive {
			if left.interactive {
				return -1
			}
			return 1
		}
		return cmp.Or(cmp.Compare(left.order, right.order),
			cmp.Compare(left.witness.SelectorIndex, right.witness.SelectorIndex),
			cmp.Compare(len(left.witness.All), len(right.witness.All)))
	})
	// Count occurrences, not unique display labels. Start with all
	// eligible witnesses so either planning deadline and every rejected
	// bundle leave an auditable remainder, even for repeated selectors.
	family.coverage.UnplannedWitnesses = len(rules)
	for _, rule := range rules {
		if time.Now().After(deadline) {
			family.coverage.PlanningCut = true
			break
		}
		witness := rule.witness
		source := variants[family.examples[rule.example].example.BaseFP]
		state, ok := witnessState(source, witness, family.groups)
		state.bindRule(witness, summary.RuleKeys)
		if !ok || state.invalid {
			// S2 cannot prove a truncated condition. Keep it visible without
			// charging a render or admitting just its partner.
			family.coverage.InvalidWitnesses++
			family.coverage.UnplannedWitnesses--
			continue
		}
		rule.ruleKey = state.witness.RuleKey
		family.witnesses = append(family.witnesses, rule)
		if witness.Requires != "" {
			state.prerequisites = []prerequisite{{witness.Candidate, "not_rendered: " + witness.Requires}}
		}
		partner := family.synthetic("partner", witness.All[:len(witness.All)-1], witness.Contexts)
		family.mandatory = append(family.mandatory, stateBundle{
			example: rule.example, states: []renderState{state, partner},
			rule: rule.label,
		})
	}
	family.timeLeft = time.Until(deadline)
	return family
}

func ensureDomain(domains map[string]designlib.Dimension, id, anchor, kind, value string) {
	dimension := domains[id]
	if dimension.ID == "" {
		dimension = designlib.Dimension{ID: id, Kind: kind, Anchor: anchor}
	}
	if !slices.Contains(dimension.Values, value) {
		dimension.Values = append(slices.Clone(dimension.Values), value)
	}
	if kind == "attr-value" {
		dimension.Kind = kind
	}
	domains[id] = dimension
}

func (family *familyPlan) inventory(domains map[string]designlib.Dimension, extracted []designlib.Dimension, rules []orderedWitness) {
	required := map[designlib.StateAssignment]bool{}
	bound := map[string]bool{}
	for _, rule := range rules {
		for _, part := range rule.witness.All {
			required[part] = true
		}
	}
	if family.binding != nil {
		for _, tuple := range family.binding.tuples {
			for _, part := range tuple {
				bound[part.ID] = true
				required[part] = true
			}
		}
	}
	// Omission means leave the element unchanged. Keep explicit off/absent
	// predicates distinct from omission when a conjunction requires them.
	defaults := map[string]string{"media.hover": "hover", "media.pointer": "fine", forcedID: "none", "media.prefers-reduced-motion": "no-preference", "media.prefers-contrast": "no-preference"}
	family.coverage.Examples = len(family.examples)
	raw := big.NewInt(int64(family.coverage.Examples))
	for _, id := range slices.Sorted(maps.Keys(domains)) {
		dimension := domains[id]
		dimension.RuleKeys = nil
		dimension.ValueKeys = nil
		values := []string{"base"}
		for _, value := range dimension.Values {
			if (value == "off" || value == "absent" || value == defaults[id]) && !required[designlib.StateAssignment{ID: id, Value: value}] {
				continue
			}
			values = append(values, value)
		}
		dimension.Values = values
		family.dimensions = append(family.dimensions, dimension)
		raw.Mul(raw, big.NewInt(int64(len(values))))
		if !bound[id] && dimension.Kind != "container" && slices.ContainsFunc(extracted, func(source designlib.Dimension) bool { return source.ID == id }) {
			family.independent = append(family.independent, dimension)
		}
	}
	feasible := new(big.Int).Set(raw)
	for _, group := range family.groups {
		// At most one class on. All other values count as inactive.
		none, one := big.NewInt(1), big.NewInt(0)
		for _, name := range group {
			for _, dimension := range family.dimensions {
				if dimension.ID != "self.class."+name || !slices.Contains(dimension.Values, "on") {
					continue
				}
				size := int64(len(dimension.Values))
				feasible.Quo(feasible, big.NewInt(size))
				one.Mul(one, big.NewInt(size-1)).Add(one, none)
				none.Mul(none, big.NewInt(size-1))
			}
		}
		feasible.Mul(feasible, none.Add(none, one))
	}
	family.coverage.Raw = raw.String()
	family.coverage.Infeasible = new(big.Int).Sub(raw, feasible).String()
}

func (family *familyPlan) synthetic(intent string, parts []designlib.StateAssignment, paths map[string]designlib.ContextPath) renderState {
	if len(parts) == 0 {
		return renderState{assignment: designlib.NewAssignment()}
	}
	state, ok := witnessState(designlib.VariantStates{Dims: family.dimensions}, designlib.StateWitness{All: parts, Confidence: "high", Contexts: paths}, family.groups)
	state.invalid = state.invalid || !ok
	state.intent = intent
	return state
}

func (family *familyPlan) probes(disableable, interactive []bool) {
	focus := designlib.StateAssignment{ID: keyboardID, Value: "on"}
	forced := designlib.StateAssignment{ID: forcedID, Value: "active"}
	probe := func(parts ...designlib.StateAssignment) renderState { return family.synthetic("probe", parts, nil) }
	base := probe()
	var paired []stateBundle
	for index := range family.examples {
		add := func(states ...renderState) {
			family.mandatory = append(family.mandatory, stateBundle{example: index, states: states})
		}
		if interactive[index] {
			add(base, probe(focus))
			add(base, probe(designlib.StateAssignment{ID: hoverID, Value: "on"}))
			if disableable[index] {
				add(base, probe(designlib.StateAssignment{ID: disabledID, Value: "on"}))
			}
			add(base, probe(designlib.StateAssignment{ID: ariaDisabledID, Value: "=true"}))
			add(base, probe(forced))
			paired = append(paired, stateBundle{example: index, states: []renderState{base, probe(focus), probe(forced), probe(focus, forced)}})
		} else {
			family.coverage.NotApplicable++
		}
		if family.binding != nil {
			for _, tuple := range family.binding.tuples {
				states := []renderState{family.synthetic("model", tuple, nil)}
				if interactive[index] {
					states = append(states, family.synthetic("model", append(slices.Clone(tuple), focus), nil))
				}
				family.model = append(family.model, stateBundle{example: index, states: states})
			}
		}
	}
	family.core = len(family.mandatory)
	family.mandatory = append(family.mandatory, paired...)
}

func (family *familyPlan) admit(bundle stateBundle, remaining *int) bool {
	example := &family.examples[bundle.example]
	fresh := map[renderKey]bool{}
	for _, state := range bundle.states {
		// An assignment is sparse. A modifier already present at rest
		// remains active unless this intervention explicitly removes it.
		for _, group := range family.groups {
			active := 0
			for _, name := range group {
				value := state.assignment.Value("self.class." + name)
				if value == "on" || value == "base" && slices.Contains(family.variants[example.example].Classes, name) {
					active++
				}
			}
			if active > 1 {
				return false
			}
		}
		if state.invalid || state.contradictory || !state.assignment.FitsEvidence() || !family.compatible(state.assignment) {
			return false
		}
		key := renderKey{bundle.example, state.assignment.Canonical()}
		if _, exists := family.scheduled[key]; !exists {
			fresh[key] = true
		}
	}
	used := family.used
	if family.coverage.Checks != nil {
		used += family.coverage.Checks.Removals
	}
	if len(fresh) > *remaining || used+len(fresh) > family.cap() {
		return false
	}
	for _, state := range bundle.states {
		key := renderKey{bundle.example, state.assignment.Canonical()}
		if index, exists := family.scheduled[key]; exists {
			// Shared probes/partners still need the witness's matched-rule proof.
			prior := &example.states[index]
			checks := prior.prerequisites
			if len(checks) < designlib.MaxMatchedRules {
				checks = append(checks, state.prerequisites...)
			}
			// A missing relation must not invalidate an independent probe.
			prefer := prior.witness.Selector == "" || len(prior.prerequisites) > 0 && len(state.prerequisites) == 0
			if prefer && state.witness.Selector != "" && (prior.intent != "probe" || len(state.prerequisites) == 0) {
				state.intent = prior.intent
				*prior = state
			}
			prior.prerequisites = checks
			continue
		}
		family.scheduled[key] = len(example.states)
		example.states = append(example.states, state)
		family.used++
		*remaining--
	}
	if bundle.rule != "" {
		family.rules[bundle.rule] = true
	}
	return true
}

func (family *familyPlan) compatible(assignment designlib.Assignment) bool {
	var parts []designlib.StateAssignment
	for _, dimension := range family.dimensions {
		value := assignment.Value(dimension.ID)
		if value == "base" {
			continue
		}
		part := designlib.StateAssignment{ID: dimension.ID, Value: value}
		for _, prior := range parts {
			if designlib.StateConflict(prior, part) {
				return false
			}
		}
		parts = append(parts, part)
	}
	return true
}

func (plan statePlan) finish(graph *designlib.StateGraph) error {
	graph.BeyondBudget = plan.beyondBudget
	graph.Dimensions = map[string][]designlib.Dimension{}
	for _, family := range plan.families {
		graph.Dimensions[family.id] = family.dimensions
		counts := graph.Skipped[family.id]
		if counts == nil {
			counts = &designlib.StateCounts{}
			graph.Skipped[family.id] = counts
		}
		if counts.Planned != family.used {
			return fmt.Errorf("family %s scheduled %d renders but recorded %d", family.id, family.used, counts.Planned)
		}
		counts.StateCoverage = &family.coverage
		for index := range graph.Evidence {
			record := &graph.Evidence[index]
			if record.Example.Family == family.id {
				record.Reachable = family.binding.reachable(*record)
			}
		}
		for _, capture := range family.captures {
			capture = designlib.CompleteCapture(capture, family.dimensions)
			graph.AddWithin(capture, family.cap())
		}
		counts.RulesWithoutWitness = []string{}
		for _, rule := range slices.Sorted(maps.Keys(family.rules)) {
			if !family.rules[rule] {
				counts.RulesWithoutWitness = append(counts.RulesWithoutWitness, rule)
			}
		}
		raw, _ := new(big.Int).SetString(counts.Raw, 10)
		excluded, _ := new(big.Int).SetString(counts.Infeasible, 10)
		counts.NotPlanned = raw.Sub(raw, excluded).Sub(raw, big.NewInt(int64(counts.Planned))).String()
		// Count multi-condition assignments and class interventions.
		// Plain focus and other standalone axes are separate.
		singles := 1
		for _, d := range family.dimensions {
			if !strings.HasPrefix(d.ID, "self.class.") {
				singles += len(d.Values) - 1
			}
		}
		combos, _ := new(big.Int).SetString(counts.Possible(), 10)
		combos.Sub(combos, big.NewInt(int64(singles*len(family.examples))))
		for _, b := range family.examples {
			for _, s := range b.states {
				if len(s.assignment) > 1 || len(s.assignment) == 1 && strings.HasPrefix(s.assignment[0], "self.class.") {
					combos.Sub(combos, big.NewInt(1))
				}
			}
		}
		counts.SyntheticOmitted = combos.String()
		if err := counts.CheckIdentities(); err != nil {
			return fmt.Errorf("family %s: %w", family.id, err)
		}
	}
	return nil
}
