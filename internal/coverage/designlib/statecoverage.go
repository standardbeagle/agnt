package designlib

import (
	"errors"
	"fmt"
	"maps"
	"math/big"
	"slices"
	"strings"
)

// A crawl can add four probe and two capture dimensions to S1's inventory.
const maxGraphDims = maxFamilyDims + 6

type PairCoverage struct {
	Covered int `json:"covered"`
	Total   int `json:"total"`
}

const PlanPriority = "Real variants first (base, keyboard focus, hover, applicable disabled states and forced colors), then forced-color focus, CSS witnesses, model tuples and pairwise combinations."

// StateCoverage is absent on pre-planner graphs.
type StateCoverage struct {
	SinglesOmitted      int            `json:"real_singles_omitted"`
	OmittedByState      map[string]int `json:"omitted_by_state,omitempty"`
	SyntheticOmitted    string         `json:"synthetic_omitted,omitempty"`
	SpaceChange         string         `json:"space_change,omitempty"`
	NotApplicable       int            `json:"interactive_not_applicable,omitempty"`
	Checks              *StateChecks   `json:"checks,omitempty"`
	Examples            int            `json:"examples"`
	Raw                 string         `json:"raw"`
	Infeasible          string         `json:"infeasible"`
	NotPlanned          string         `json:"not_planned"`
	Pairs               PairCoverage   `json:"pairs"`
	RulesWithoutWitness []string       `json:"rules_without_witness"`
	UnplannedWitnesses  int            `json:"unplanned_witnesses,omitempty"`
	InvalidWitnesses    int            `json:"invalid_witnesses,omitempty"`
	ModelBound          bool           `json:"model_bound"`
	PlanningCut         bool           `json:"planning_cut,omitempty"`
	CheckBudget         int            `json:"budget,omitempty"`
}

func (counts *StateCounts) CheckIdentities() error {
	if counts.StateCoverage == nil {
		return errors.New("missing state coverage")
	}
	total := counts.RenderedPure
	for _, reasons := range []map[string]int{counts.RenderedImpure, counts.UnmeasuredImpure, counts.NotRendered} {
		for _, number := range reasons {
			total += number
		}
	}
	if counts.Planned != total || counts.Planned < 0 || counts.Planned > MaxEvidence {
		return fmt.Errorf("state accounting: planned %d, outcomes %d", counts.Planned, total)
	}
	if counts.CheckBudget < 0 || counts.CheckBudget > MaxEvidence || counts.CheckBudget > 0 && counts.Planned > counts.CheckBudget {
		return fmt.Errorf("state accounting: budget %d, planned %d", counts.CheckBudget, counts.Planned)
	}
	if counts.SinglesOmitted < 0 || counts.SinglesOmitted > 5*counts.Examples || len(counts.OmittedByState) > 5 || !boundedText(counts.SpaceChange, 512) || len(counts.SyntheticOmitted) > 64 {
		return errors.New("invalid plan omissions")
	}
	if counts.SyntheticOmitted != "" {
		n, ok := new(big.Int).SetString(counts.SyntheticOmitted, 10)
		unplanned, valid := new(big.Int).SetString(counts.NotPlanned, 10)
		if !ok || !valid || n.Sign() < 0 || new(big.Int).Add(n, big.NewInt(int64(counts.SinglesOmitted))).Cmp(unplanned) > 0 || n.String() != counts.SyntheticOmitted {
			return errors.New("invalid synthetic count")
		}
	}
	omitted := 0
	for label, n := range counts.OmittedByState {
		if !boundedText(label, 64) || n <= 0 || n > counts.Examples {
			return errors.New("invalid omitted state")
		}
		omitted += n
	}
	if omitted != counts.SinglesOmitted {
		return errors.New("inconsistent single-state omissions")
	}
	sum := big.NewInt(int64(counts.Planned))
	for _, decimal := range []string{counts.Infeasible, counts.NotPlanned} {
		// 38 axes of at most 18 values and 16,000 examples fit in 64 digits.
		if len(decimal) > 64 {
			return errors.New("state count exceeds domain limits")
		}
		number, ok := new(big.Int).SetString(decimal, 10)
		if !ok || number.Sign() < 0 || number.String() != decimal {
			return errors.New("invalid state count")
		}
		sum.Add(sum, number)
	}
	if sum.String() != counts.Raw {
		return fmt.Errorf("state accounting: raw %s, accounted %s", counts.Raw, sum)
	}
	return nil
}

func (graph *StateGraph) checkDomains() error {
	bad := errors.New("invalid state graph inventory")
	planned := 0
	for family, counts := range graph.Skipped {
		if counts.StateCoverage == nil {
			continue // S2 graphs predate the inventory.
		}
		planned += counts.Planned
		if dims, ok := graph.Dimensions[family]; planned > MaxEvidence || !ok || counts.NotApplicable < 0 || counts.NotApplicable > counts.Examples || len(dims) == 0 && counts.NotApplicable != counts.Examples {
			return bad
		}
	}
	for family, dimensions := range graph.Dimensions {
		counts := graph.Skipped[family]
		if counts == nil || counts.StateCoverage == nil || len(dimensions) > maxGraphDims || counts.Examples < 1 || counts.Examples > MaxPages*MaxComponents || counts.Pairs.Covered < 0 || counts.Pairs.Covered > counts.Pairs.Total || counts.CapturesCut < 0 {
			return bad
		}
		raw := big.NewInt(int64(counts.Examples))
		if counts.InvalidWitnesses < 0 || counts.UnplannedWitnesses < 0 || counts.InvalidWitnesses > counts.Examples*maxWitnesses-counts.UnplannedWitnesses {
			return bad
		}
		seen := map[string]bool{}
		for _, dimension := range dimensions {
			if dimension.ID == "" || !boundedText(dimension.ID, 200) || seen[dimension.ID] || len(dimension.Values) == 0 || len(dimension.Values) > maxDimValues+2 || dimension.Values[0] != "base" {
				return bad
			}
			seen[dimension.ID] = true
			raw.Mul(raw, big.NewInt(int64(len(dimension.Values))))
			for i, value := range dimension.Values {
				if !boundedText(value, 200) || slices.Contains(dimension.Values[:i], value) {
					return bad
				}
			}
		}
		if counts.Raw != raw.String() {
			return bad
		}
		for _, rule := range counts.RulesWithoutWitness {
			if !boundedText(rule, MaxSelectorLen) {
				return bad
			}
		}
	}
	for _, family := range graph.BeyondBudget {
		if counts := graph.Skipped[family]; counts == nil || counts.Planned != 0 {
			return bad
		}
	}
	return nil
}

// StateConflict is shared by pair generation and bundle admission. The
// anchor is part of the identity, including for mutually exclusive pseudos.
func StateConflict(first, second StateAssignment) bool {
	if first.ID == second.ID {
		return first.Value != second.Value
	}
	if first.ID == "media.pointer" {
		first, second = second, first
	}
	if first.ID == "media.hover" && second.ID == "media.pointer" {
		return first.Value == "none" && second.Value == "fine" || first.Value == "hover" && second.Value == "coarse"
	}
	if first.Value != "on" {
		first, second = second, first
	}
	if first.Value != "on" {
		return false
	}
	if second.Value == "off" {
		// Apply the same implications as S1's normalizeConditions, including
		// the logical keyboard-focus dimension folded from :focus-visible.
		id := first.ID
		if id == "self.keyboard-focus" {
			id = "self.pseudo.focus-visible"
		}
		if split := strings.LastIndex(id, ".pseudo."); split >= 0 {
			prefix := id[:split+len(".pseudo.")]
			for _, implied := range impliedPseudos[id[len(prefix):]] {
				if second.ID == prefix+implied {
					return true
				}
			}
		}
		return false
	}
	if second.Value != "on" {
		return false
	}
	split := strings.LastIndex(first.ID, ".pseudo.")
	if split < 0 {
		return false
	}
	prefix := first.ID[:split+len(".pseudo.")]
	name := strings.TrimPrefix(first.ID, prefix)
	for _, pair := range oppositePseudos {
		if name == pair[0] && second.ID == prefix+pair[1] || name == pair[1] && second.ID == prefix+pair[0] {
			return true
		}
	}
	return false
}

// FamilyEvidence remaps crawl-wide edge endpoints to stable family-local
// indices before either the view or MCP applies filters or pagination.
func (graph *StateGraph) FamilyEvidence(family string) ([]Evidence, []Edge) {
	records, edges := []Evidence{}, []Edge{}
	if graph == nil {
		return records, edges
	}
	indices := map[int]int{}
	for index, record := range graph.Evidence {
		if record.Example.Family == family {
			indices[index] = len(records)
			records = append(records, record)
		}
	}
	for _, edge := range graph.Edges {
		from, hasFrom := indices[edge.From]
		to, hasTo := indices[edge.To]
		if hasFrom && hasTo {
			edges = append(edges, Edge{from, to})
		}
	}
	return records, edges
}

// Display removes the duplicate equality operator from attribute predicates.
// Keep graph identity and proof checks in their original storage encoding.
func (a Assignment) Display() Assignment {
	out := slices.Clone(a)
	for i, pair := range out {
		out[i] = displayPredicate(pair)
	}
	return out
}
func displayPredicate(pair string) string {
	id, value, _ := strings.Cut(pair, "=")
	if strings.Contains(id, ".attr.") && strings.HasPrefix(value, "=") {
		return id + value
	}
	return pair
}

func (assignment Assignment) Value(id string) string {
	prefix := StatePair(id, "")
	for _, pair := range assignment {
		if value, ok := strings.CutPrefix(pair, prefix); ok {
			return value
		}
	}
	return "base"
}

func (graph *StateGraph) FamilyDimensions(family FamilyStates) []Dimension {
	if graph != nil && graph.Dimensions[family.Family] != nil {
		return graph.Dimensions[family.Family]
	}
	dimensions := slices.Clone(family.Dims)
	for index := range dimensions {
		dimensions[index].RuleKeys = nil
		dimensions[index].ValueKeys = nil
	}
	return dimensions
}

// CompleteCapture records only what the legacy style reader actually
// measured. Missing values cannot be treated as the unchanged example.
func CompleteCapture(record Evidence, dimensions []Dimension) Evidence {
	for _, dimension := range dimensions {
		if record.Assignment.Value(dimension.ID) == "base" {
			record.Assignment = append(record.Assignment, StatePair(dimension.ID, "unknown"))
		}
	}
	record.Assignment = NewAssignment(record.Assignment...)
	record.Key = record.Assignment.LogicalKey()
	record.Reachable = "captured"
	return record
}

// InspectionGraph also exposes the legacy hover/focus captures when
// rendering was off. It never publishes a graph or navigates a page.
func (store *Store) InspectionGraph(states StatesSummary) *StateGraph {
	if graph := store.StateGraph(); graph != nil {
		return graph
	}
	graph := NewStateGraph()
	graph.Dimensions = map[string][]Dimension{}
	for _, family := range states.Families {
		graph.Dimensions[family.Family] = graph.FamilyDimensions(family)
	}
	var captures []Evidence
	for _, page := range store.Pages() {
		for _, component := range page.Obs.Components {
			if component.Sel == "" {
				continue
			}
			for _, name := range []string{"hover", "focus"} {
				style, observed := component.States[name]
				if !observed {
					continue
				}
				family := component.Family
				id := "self.pseudo." + name
				dimensions := graph.Dimensions[family]
				if !slices.ContainsFunc(dimensions, func(dimension Dimension) bool { return dimension.ID == id }) {
					graph.Dimensions[family] = append(dimensions, Dimension{ID: id, Kind: "pseudo", Anchor: "self", Values: []string{"base", "on"}})
				}
				captures = append(captures, Evidence{
					Example: ExampleIdentity{Family: family, BaseFP: component.FP, Route: page.Route, Selector: component.Sel},
					Env:     Environment{ViewportW: page.Obs.W}, Origin: "captured", Render: "not_rendered: captured",
					CapturedStyle: &style, Assignment: NewAssignment(StatePair(id, "on")),
				})
			}
		}
	}
	for _, record := range captures {
		graph.Add(CompleteCapture(record, graph.Dimensions[record.Example.Family]))
	}
	return graph
}

// The denominator is the planner's modeled space after explicit exclusions.
// Remaining feasibility constraints are tested during admission and render.
func (c *StateCounts) Possible() string {
	n, ok := new(big.Int).SetString(c.NotPlanned, 10)
	if !ok {
		return "unknown"
	}
	return n.Add(n, big.NewInt(int64(c.Planned))).String()
}

// OtherOmitted accounts for bases and non-core conditions such as plain :focus.
func (c *StateCounts) OtherOmitted() string {
	all, ok := new(big.Int).SetString(c.NotPlanned, 10)
	synthetic, known := new(big.Int).SetString(c.SyntheticOmitted, 10)
	if !ok || !known {
		return ""
	}
	return all.Sub(all, synthetic).Sub(all, big.NewInt(int64(c.SinglesOmitted))).String()
}

func (c *StateCounts) Priority() string { return PlanPriority }
func (c *StateCounts) Checked() int {
	n := c.RenderedPure
	for _, v := range c.RenderedImpure {
		n += v
	}
	return n
}
func (c *StateCounts) Budget() int {
	if c != nil && c.StateCoverage != nil && c.CheckBudget > 0 {
		return c.CheckBudget
	}
	return MaxFamilyEvidence
}
func (c *StateCounts) Exhausted() bool {
	budget := c.Budget()
	return c.Planned >= budget || c.Checks != nil && c.Planned+c.Checks.Removals >= budget
}

// The same partition drives the coverage sum and the Evidence filter.
func coreAssignment(a Assignment) bool {
	if len(a) == 0 {
		return true
	}
	if len(a) != 1 {
		return false
	}
	switch a[0] {
	case "self.keyboard-focus=on", "self.pseudo.hover=on", "self.pseudo.disabled=on", "self.attr.aria-disabled==true", "media.forced-colors=active":
		return true
	}
	return false
}

func extraKind(e Evidence) string {
	if e.Origin != "rendered" || !e.Measured() || coreAssignment(e.Assignment) {
		return ""
	}
	for _, part := range e.Assignment {
		if strings.HasPrefix(part, "self.class.") {
			return "Modifiers"
		}
	}
	for _, part := range e.Assignment {
		if strings.HasPrefix(part, "media.") && len(e.Assignment) > 1 {
			return "Media pairs"
		}
	}
	if len(e.Assignment) > 1 {
		return "Combined interactions"
	}
	if e.Witness != nil {
		return "Rule experiments"
	}
	return "Other conditions"
}

// Only count isolated checks on the observed variants. A planned probe
// that failed to render or suffered interference cannot support "all".
func coreSummary(component Component, n *StateCounts, records []Evidence) string {
	if n == nil || n.StateCoverage == nil || n.Planned == 0 {
		return ""
	}
	cells := map[string]map[string]bool{}
	for _, e := range records {
		if e.Origin != "rendered" || !coreAssignment(e.Assignment) {
			continue
		}
		fp := e.Example.BaseFP
		if cells[fp] == nil {
			cells[fp] = map[string]bool{}
		}
		cells[fp][strings.Join(e.Assignment, "")] = e.Render == "pure" && e.Measurement != nil
	}
	total, variants, planned, measured := len(component.Variants), 0, 0, 0
	for _, v := range component.Variants {
		row := cells[v.FP]
		if row[""] {
			variants++
		}
		for _, ok := range row {
			planned++
			if ok {
				measured++
			}
		}
	}
	return fmt.Sprintf("%d of %d %s · %d of %d core %s", variants, total, plural(total, "variant", "variants"), measured, planned, plural(planned, "check", "checks"))
}

const SpaceExplanation = "Some combinations may never appear in your app. The count includes every allowed mix of classes, states and media conditions for each example."

type PlanOverview struct {
	CoreRendered, Extra                             int
	Rendered                                        int
	Budget                                          int
	Single                                          bool
	Exclusive                                       []string
	Core, Model, Omissions, Categories, SpaceChange string
	Disclosure                                      string
	Isolated                                        int
	SyntheticByCategory                             map[string]string
	ForcedPairs                                     map[string]int
}

// PlanOverview describes the stored sample. Only a full crawl recomputes
// the inventory, even when a targeted recheck replaces individual rows.
func (g *StateGraph) PlanOverview(component Component) PlanOverview {
	id := component.Family
	n := g.Skipped[id]
	if n == nil || n.StateCoverage == nil {
		return PlanOverview{}
	}
	records, _ := g.FamilyEvidence(id)
	p := PlanOverview{Core: coreSummary(component, n, records), SpaceChange: n.SpaceChange, Budget: n.Budget()}
	_, p.Single = g.Refreshed[id]
	if p.Core == "" {
		p.Core = "No checks planned"
	}
	p.Rendered = n.Checked()
	for _, e := range records {
		if extraKind(e) != "" {
			p.Extra++
		}
	}
	p.CoreRendered = p.Rendered - p.Extra
	p.Isolated = n.RenderedPure
	p.Disclosure = "How we counted"
	p.Model = grouped(n.Possible()) + " modelled " + countNoun(n.Possible(), "state")
	if n.SyntheticOmitted == "" {
		p.Omissions = grouped(n.NotPlanned) + " unplanned"
		return p
	}
	var gaps []string
	if n.SinglesOmitted > 0 {
		var singles []string
		for _, k := range slices.Sorted(maps.Keys(n.OmittedByState)) {
			singles = append(singles, fmt.Sprintf("%d %s", n.OmittedByState[k], k))
		}
		gap := fmt.Sprintf("%d core %s omitted", n.SinglesOmitted, plural(n.SinglesOmitted, "check", "checks"))
		if len(singles) > 0 {
			gap += " (" + strings.Join(singles, ", ") + ")"
		}
		gaps = append(gaps, gap)
	}
	if n.SyntheticOmitted != "0" {
		if possible, ok := new(big.Int).SetString(n.Possible(), 10); ok {
			others := possible.Sub(possible, big.NewInt(int64(p.CoreRendered))).String()
			p.Disclosure = fmt.Sprintf("%d of %s other combinations sampled — why?", p.Extra, grouped(others))
		}
		gaps = append(gaps, grouped(n.SyntheticOmitted)+" untested synthetic "+countNoun(n.SyntheticOmitted, "combination"))
	}
	if other := n.OtherOmitted(); other != "0" {
		gaps = append(gaps, grouped(other)+" other unplanned "+countNoun(other, "check")+" (bases or single states)")
	}
	if len(gaps) == 0 {
		gaps = append(gaps, "No omissions from the plan")
	}
	p.Omissions = strings.Join(gaps, " · ")
	p.SyntheticByCategory = syntheticGaps(n, g.Dimensions[id], records)
	var labels []string
	for _, k := range slices.Sorted(maps.Keys(p.SyntheticByCategory)) {
		labels = append(labels, grouped(p.SyntheticByCategory[k])+" "+k)
	}
	p.Categories = strings.Join(labels, " · ")
	if p.SyntheticByCategory != nil {
		p.ForcedPairs = omittedForcedPairs(n.Examples, g.Dimensions[id], records)
	}
	return p
}

// Headline says in one line how much of the model was rendered.
func (p PlanOverview) Headline(findings int) string {
	return fmt.Sprintf("%d of %s rendered (%s). %d %s.", p.Rendered, p.Model, p.Core, findings, plural(findings, "finding", "findings"))
}

func countNoun(n, noun string) string {
	if n == "1" {
		return noun
	}
	return noun + "s"
}

// Count the exact two-condition checks without conflating a larger
// intervention with a test of the pair on the original variant.
func omittedForcedPairs(examples int, dims []Dimension, records []Evidence) map[string]int {
	const forced = "media.forced-colors"
	if !slices.ContainsFunc(dims, func(d Dimension) bool { return d.ID == forced && slices.Contains(d.Values, "active") }) {
		return nil
	}
	out := map[string]int{}
	for _, d := range dims {
		if d.ID == forced {
			continue
		}
		for _, value := range d.Values {
			if value != "base" {
				out[displayPredicate(StatePair(d.ID, value))] = examples
			}
		}
	}
	for _, e := range records {
		if e.Origin != "rendered" || len(e.Assignment) != 2 || e.Assignment.Value(forced) != "active" {
			continue
		}
		for _, part := range e.Assignment.Display() {
			if out[part] > 1 {
				out[part]--
			} else {
				delete(out, part)
			}
		}
	}
	return out
}

// Partition multi-axis assignments and class interventions by the kinds
// of changes involved. Exclusivity affects only class choices, so recover
// their joint count from Possible without enumerating the product.
func syntheticGaps(n *StateCounts, dims []Dimension, records []Evidence) map[string]string {
	if n.Examples < 1 || n.SyntheticOmitted == "0" {
		return nil
	}
	const (
		variant = 1
		state   = 2
		media   = 4
	)
	category := func(id string) int {
		switch axisGroup(id) {
		case "Variant":
			return variant
		case "Media":
			return media
		default:
			return state
		}
	}
	possible, ok := new(big.Int).SetString(n.Possible(), 10)
	if !ok {
		return nil
	}
	choices := map[int]*big.Int{state: big.NewInt(1), media: big.NewInt(1)}
	singles := map[int]int{}
	for _, d := range dims {
		k := category(d.ID)
		if k != variant {
			choices[k].Mul(choices[k], big.NewInt(int64(len(d.Values))))
			singles[k] += len(d.Values) - 1
		}
	}
	size := big.NewInt(int64(n.Examples))
	divisor := new(big.Int).Mul(size, choices[state])
	divisor.Mul(divisor, choices[media])
	if divisor.Sign() <= 0 {
		return nil
	}
	choices[variant] = possible.Quo(possible, divisor)
	one := big.NewInt(1)
	for _, v := range choices {
		v.Sub(v, one)
	}
	labels := []string{"", "variant only", "states only", "variant + state", "media only", "variant + media", "state + media", "variant + state + media"}
	counts := make([]*big.Int, len(labels))
	for mask := 1; mask < len(labels); mask++ {
		v := big.NewInt(1)
		for k, c := range choices {
			if mask&k != 0 {
				v.Mul(v, c)
			}
		}
		v.Sub(v, big.NewInt(int64(singles[mask])))
		counts[mask] = v.Mul(v, size)
	}
	planned := 0
	for _, e := range records {
		if e.Origin != "rendered" {
			continue
		}
		planned++
		mask := 0
		for _, part := range e.Assignment {
			id, _, _ := strings.Cut(part, "=")
			mask |= category(id)
		}
		if len(e.Assignment) > 1 || mask == variant {
			counts[mask].Sub(counts[mask], one)
		}
	}
	// Never guess which category a dropped record would have occupied.
	total := new(big.Int)
	out := map[string]string{}
	for i, v := range counts[1:] {
		if v.Sign() < 0 {
			return nil
		}
		if v.Sign() > 0 {
			out[labels[i+1]] = v.String()
		}
		total.Add(total, v)
	}
	if planned != n.Planned || total.String() != n.SyntheticOmitted {
		return nil
	}
	return out
}

func (p *PlanOverview) addExclusive(groups [][]string, dims []Dimension) {
	for _, group := range groups {
		active := 0
		for _, name := range group {
			if slices.ContainsFunc(dims, func(d Dimension) bool { return d.ID == "self.class."+name }) {
				active++
			}
		}
		if active < 2 {
			continue
		}
		p.Exclusive = append(p.Exclusive, `exclusive "`+strings.Join(group, `" "`)+`"`)
	}
}
