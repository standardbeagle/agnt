package designlib

import (
	"errors"
	"fmt"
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

const PlanPriority = "Real variants first (base, keyboard focus, hover, applicable disabled states and forced colours), then forced-colour focus, CSS witnesses, model tuples and pairwise combinations."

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
	CapturesCut         int            `json:"captures_cut,omitempty"`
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
	if counts.Planned != total || counts.Planned < 0 || counts.Planned > MaxFamilyEvidence {
		return fmt.Errorf("state accounting: planned %d, outcomes %d", counts.Planned, total)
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

func (c *StateCounts) PlanSummary() string {
	possible := c.Possible()
	unit := "states"
	if possible == "1" {
		unit = "state"
	}
	return fmt.Sprintf("%d of %s possible %s checked (budget %d per component)", c.Checked(), possible, unit, c.Budget())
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
func (c *StateCounts) Percentage() string {
	total, ok := new(big.Int).SetString(c.Possible(), 10)
	if !ok || total.Sign() <= 0 {
		return ""
	}
	ratio, _ := new(big.Rat).SetFrac(big.NewInt(int64(100*c.Checked())), total).Float64()
	if ratio > 0 && ratio < 0.01 {
		return "<0.01%"
	}
	return fmt.Sprintf("%.2f%%", ratio)
}
func (c *StateCounts) Checked() int {
	n := c.RenderedPure
	for _, v := range c.RenderedImpure {
		n += v
	}
	return n
}
func (c *StateCounts) Budget() int { return MaxFamilyEvidence }
func (c *StateCounts) Exhausted() bool {
	return c.Planned == MaxFamilyEvidence || c.Checks != nil && c.Planned+c.Checks.Removals >= MaxFamilyEvidence
}
