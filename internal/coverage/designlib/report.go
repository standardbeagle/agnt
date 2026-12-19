package designlib

import (
	"cmp"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"maps"
	"path"
	"slices"
	"strings"
)

// Counts come from the planner, including refusals before a measurement.
// Legacy graphs can also count omitted attempts without an evidence row.
const CoverageGloss = "Planned checks are the states selected for testing. Pure means isolated, impure means other changes interfered, and not rendered means the check did not finish. Captured observations come from the page crawl and are counted separately."

type Coverage struct {
	NotApplicable int            `json:"interactive_not_applicable,omitempty"`
	Planned       int            `json:"planned"`
	Pure          int            `json:"pure"`
	Impure        int            `json:"impure"`
	NotRendered   int            `json:"not_rendered"`
	Captured      int            `json:"captured"`
	Evidence      int            `json:"evidence_records"`
	Findings      int            `json:"findings"`
	Reasons       map[string]int `json:"reasons,omitempty"`
	NoPlan        string         `json:"no_plan,omitempty"`
}

func (g *StateGraph) Coverage(family string) Coverage {
	c := Coverage{Reasons: map[string]int{}}
	if g == nil {
		return c
	}
	for id, n := range g.Skipped {
		if family != "" && family != id {
			continue
		}
		if n.StateCoverage != nil {
			c.NotApplicable += n.NotApplicable
		}
		c.Planned += n.Planned
		c.Captured += n.Captured
		c.Pure += n.RenderedPure
		c.Findings += len(g.Findings[id])
		for _, reasons := range []map[string]int{n.RenderedImpure, n.UnmeasuredImpure} {
			for k, v := range reasons {
				c.Impure += v
				c.Reasons[k] += v
			}
		}
		for k, v := range n.NotRendered {
			c.NotRendered += v
			c.Reasons[k] += v
		}
	}
	if c.Planned == 0 {
		c.NoPlan = "No eligible CSS state examples in the current crawl"
		if slices.Contains(g.BeyondBudget, family) {
			c.NoPlan = "Crawl render budget exhausted"
		}
		if n := g.Skipped[family]; n != nil {
			if n.StateCoverage == nil {
				c.NoPlan = "Only captured observations are available"
			}
			if n.StateCoverage != nil && n.PlanningCut {
				c.NoPlan = "Planning time limit reached"
			}
		}
	}
	for _, e := range g.Evidence {
		if family == "" || e.Example.Family == family {
			c.Evidence++
		}
	}
	return c
}
func (c Coverage) Gloss() string { return CoverageGloss }
func (c Coverage) Breakdown() string {
	return fmt.Sprintf("%d planned · %d pure · %d impure · %d not rendered", c.Planned, c.Pure, c.Impure, c.NotRendered)
}
func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}

func (c Coverage) Records() string {
	attempts := c.Evidence - c.Captured
	return fmt.Sprintf("%d evidence %s = %d planned %s + %d captured %s",
		c.Evidence, plural(c.Evidence, "record", "records"), attempts, plural(attempts, "attempt", "attempts"),
		c.Captured, plural(c.Captured, "observation", "observations"))
}
func (c Coverage) ReasonsText() string {
	if c.Planned == 0 {
		return c.NoPlan
	}
	keys := slices.Sorted(maps.Keys(c.Reasons))
	slices.SortStableFunc(keys, func(a, b string) int { return cmp.Compare(c.Reasons[b], c.Reasons[a]) })
	var reasons []string
	for _, k := range keys[:min(3, len(keys))] {
		name := k
		if k == "covered by unknown" {
			name = "hit test found an unidentified obstruction"
		}
		reasons = append(reasons, fmt.Sprintf("%d %s", c.Reasons[k], name))
	}
	if len(keys) > 3 {
		reasons = append(reasons, fmt.Sprintf("+%d more reasons", len(keys)-3))
	}
	return strings.Join(reasons, " · ")
}
func (g *StateGraph) Total() Coverage { return g.Coverage("") }

type Change struct {
	Before string `json:"before"`
	After  string `json:"after"`
}

func Diff(base, e Evidence) map[string]Change {
	if !base.Measured() || !e.Measured() {
		return nil
	}
	changes := map[string]Change{}
	for key, before := range base.Longhands {
		if after := e.Longhands[key]; after != before {
			changes[key] = Change{before, after}
		}
	}
	for key, after := range e.Longhands {
		if _, ok := base.Longhands[key]; !ok {
			changes[key] = Change{"", after}
		}
	}
	return changes
}
func Bases(records []Evidence) map[ExampleIdentity]Evidence {
	out := map[ExampleIdentity]Evidence{}
	for _, e := range records {
		if e.Origin == "rendered" && len(e.Assignment) == 0 {
			out[e.Example] = e
		}
	}
	return out
}

func stableID(parts ...string) string {
	data, _ := json.Marshal(parts)
	h := sha256.Sum256(data)
	return fmt.Sprintf("%x", h[:12])
}

func (e Evidence) StableID() string {
	x := e.Example
	env, _ := json.Marshal(e.Env)
	// Keep the same address across style changes and reordering. A style
	// fingerprint is a result, not part of the identity of an example.
	return "e" + stableID(x.Family, x.Persona, x.Fixture, x.Route, x.Selector, e.Label, e.Origin, e.Assignment.Canonical(), string(env))[:12]
}

func (c Component) VariantName(e Evidence) string {
	for _, v := range c.Variants {
		if v.FP == e.Example.BaseFP {
			return v.Name
		}
	}
	return c.Name
}
func (e Evidence) Name() string {
	if e.Label != "" {
		return e.Label + " (" + e.Example.Route + ")"
	}
	return e.Example.Route + " " + e.Example.Selector
}

type Examples struct {
	Count int      `json:"count"`
	Names []string `json:"names,omitempty"`
}

func (x *Examples) Add(name string) {
	x.Count++
	if len(x.Names) < 3 {
		x.Names = append(x.Names, name)
	}
}
func (x Examples) String() string {
	label := "examples"
	if x.Count == 1 {
		label = "example"
	}
	s := fmt.Sprintf("%d %s", x.Count, label)
	if len(x.Names) > 0 {
		s += " · " + strings.Join(x.Names, ", ")
	}
	return s
}

func location(source string, line int64) string {
	if source == "" {
		return ""
	}
	file := path.Base(source)
	if line > 0 {
		return fmt.Sprintf("%s:%d", file, line)
	}
	return file
}
func (r MatchedRule) Location() string { return location(r.SourceFile, r.Line) }
func (f Finding) Location() string     { return location(f.Source, f.Line) }

type Review struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"`
	Rule      string `json:"rule,omitempty"`
	Status    string `json:"status"`
	Rechecked int    `json:"rechecked"`
	Previous  int    `json:"previous"`
	Evidence  []int  `json:"evidence"`
}

func (r Review) Title() string {
	if r.Kind == "no_visible_focus" {
		return "Keyboard focus"
	}
	return strings.ReplaceAll(r.Kind, "_", " ")
}

// Only an affirmative measurement can close a previous issue. A lost
// example, an unavailable prerequisite or inconclusive paint stays open.
func (g *StateGraph) passed(f Finding, base, e Evidence) bool {
	if !g.Eligible(e) {
		return false
	}
	if f.Kind == "no_match" {
		// A rule disappearing is inconclusive. Require a positive match
		// in the original context, including any media or container rules.
		return slices.ContainsFunc(e.MatchedRules, func(r MatchedRule) bool {
			return strings.TrimSpace(strings.Join(r.At, " ")+" "+r.Selector) == f.Rule
		})
	}
	if !g.Eligible(base) {
		return false
	}
	m := e.Measurement
	switch f.Kind {
	case "no_visible_focus":
		return m.FocusPaintChanged && e.Intent == "probe" && base.Measurement.Enabled && m.TabReachable && e.Longhands["outline-style"] != "" && e.Longhands["outline-style"] != "none" && e.Longhands["outline-style"] != "hidden" && px(e.Longhands["outline-width"]) > 0 && (base.Longhands["outline-style"] != e.Longhands["outline-style"] || base.Longhands["outline-width"] != e.Longhands["outline-width"])
	case "contrast":
		return m.Ratio > 0 && m.Ratio >= m.Threshold && base.Measurement.Ratio > 0 && base.Measurement.Ratio >= base.Measurement.Threshold
	case "target_size":
		return m.Interactive && m.Width >= 24 && m.Height >= 24
	}
	return false
}

func (g *StateGraph) comparePrevious(previous *StateGraph) {
	if previous == nil {
		return
	}
	g.Reviews = map[string][]Review{}
	for family, old := range previous.Findings {
		records, _ := g.FamilyEvidence(family)
		prior, _ := previous.FamilyEvidence(family)
		bases := Bases(records)
		current := map[string]int{}
		for i, e := range records {
			current[e.StableID()] = i
		}
		for _, f := range old {
			if f.ID == "" {
				continue
			}
			persistent := false
			for i, n := range g.Findings[family] {
				if n.ID == f.ID {
					g.Findings[family][i].Status = "persistent"
					persistent = true
				}
			}
			if persistent {
				continue
			}
			r := Review{ID: f.ID, Rule: f.Rule, Kind: f.Kind, Status: "not rechecked"}
			for _, i := range f.targets(prior) {
				r.Previous++
				j, ok := current[prior[i].StableID()]
				if !ok {
					continue
				}
				e := records[j]
				if g.passed(f, bases[e.Example], e) {
					r.Rechecked++
					r.Evidence = append(r.Evidence, j)
				}
			}
			if r.Previous > 0 && r.Rechecked == r.Previous {
				r.Status = "resolved"
			}
			g.Reviews[family] = append(g.Reviews[family], r)
		}
	}
	for family, list := range g.Findings {
		prior, _ := previous.FamilyEvidence(family)
		measured := map[string]bool{}
		for _, e := range prior {
			if e.Render == "pure" {
				measured[e.StableID()] = true
			}
		}
		records, _ := g.FamilyEvidence(family)
		for i := range list {
			if list[i].Status == "" {
				list[i].Status = "new"
				for _, j := range list[i].targets(records) {
					if !measured[records[j].StableID()] {
						list[i].Status = "newly_checked"
						break
					}
				}
			}
		}
	}
}

// StatesJSON preserves the order of the actionable fields after the
// daemon's IPC map round trip. The remaining keys sort deterministically.
func StatesJSON(result map[string]any) ([]byte, error) {
	keys := slices.Sorted(maps.Keys(result))
	first := []string{"summary", "findings", "since_last_crawl", "family", "name", "evidence_next_offset", "evidence_total"}
	var data []byte
	data = append(data, '{')
	for i, key := range append(first, keys...) {
		if i >= len(first) && slices.Contains(first, key) {
			continue
		}
		v, ok := result[key]
		if !ok {
			continue
		}
		raw, err := json.Marshal(v)
		if err != nil {
			return nil, err
		}
		if len(data) > 1 {
			data = append(data, ',')
		}
		k, _ := json.Marshal(key)
		data = append(data, k...)
		data = append(data, ':')
		data = append(data, raw...)
	}
	return append(data, '}'), nil
}

func ValidateStateFilters(status string, ids []string) error {
	if status != "" && status != "pure" && status != "impure" && status != "not_rendered" {
		return fmt.Errorf("status must be pure, impure or not_rendered")
	}
	if len(ids) > 2*MaxEvidence {
		return fmt.Errorf("too many evidence_ids")
	}
	for _, id := range ids {
		if id == "" || len(id) > 64 {
			return fmt.Errorf("invalid evidence ID")
		}
	}
	return nil
}

func EvidenceIDs(records []Evidence, indices []int) []string {
	ids := make([]string, len(indices))
	for n, i := range indices {
		ids[n] = records[i].StableID()
	}
	return ids
}

// CompactDiff groups only equivalent changes. The complete longhands
// remain available for attribution and full-detail measurements.
func CompactDiff(base, e Evidence) map[string]Change {
	changes := Diff(base, e)
	for _, part := range []string{"color", "width", "style"} {
		var keys []string
		for _, side := range []string{"top", "right", "bottom", "left", "inline-start", "inline-end", "block-start", "block-end"} {
			key := "border-" + side + "-" + part
			if _, ok := changes[key]; ok {
				keys = append(keys, key)
			}
		}
		// Two changed physical sides can have four entries with aliases.
		// Only use a shorthand when every physical side actually changed.
		if !slices.Contains(keys, "border-top-"+part) || !slices.Contains(keys, "border-right-"+part) || !slices.Contains(keys, "border-bottom-"+part) || !slices.Contains(keys, "border-left-"+part) {
			continue
		}
		change := changes[keys[0]]
		if slices.ContainsFunc(keys, func(k string) bool { return changes[k] != change }) {
			continue
		}
		for _, key := range keys {
			delete(changes, key)
		}
		changes["border-"+part] = change
	}
	return changes
}
