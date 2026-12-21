package designlib

import (
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strings"
)

// Indices are zero-based in FamilyEvidence, before filters or pagination.
// An exhaustive binding proof needs no browser record.
type Finding struct {
	Condition    string          `json:"condition,omitempty"`
	ID           string          `json:"id,omitempty"`
	Severity     string          `json:"severity,omitempty"`
	Status       string          `json:"status,omitempty"`
	Source       string          `json:"source,omitempty"`
	Line         int64           `json:"line,omitempty"`
	Edit         *SourceLocation `json:"edit,omitempty"`
	Affected     Examples        `json:"affected"`
	Untested     *Examples       `json:"untested,omitempty"`
	BaseMeasured string          `json:"base_measured,omitempty"`
	Measured     string          `json:"measured,omitempty"`
	Required     string          `json:"required,omitempty"`
	Next         string          `json:"next,omitempty"`
	Kind         string          `json:"kind"`
	Message      string          `json:"message"`
	Contract     string          `json:"contract"`
	Evidence     []int           `json:"evidence"`
	Rule         string          `json:"rule,omitempty"`
	Declaration  string          `json:"declaration,omitempty"`
	Winner       string          `json:"winning_rule,omitempty"`
	AlsoSetBy    []string        `json:"also_set_by,omitempty"`
}

type StateChecks struct {
	UnusedHere     int `json:"unused_here"`
	Undetermined   int `json:"contrast_undetermined"`
	Removals       int `json:"removals"`
	RemovalSkipped int `json:"removals_skipped"`
	RemovalFailed  int `json:"removals_failed"`
	FindingsCut    int `json:"findings_cut,omitempty"`
}

// Zero ratio means unknown. Compare the unrounded ratio to the threshold.
type StateMeasurement struct {
	FocusPaintChanged bool      `json:"focus_paint_changed,omitempty"`
	Width             float64   `json:"width"`
	Height            float64   `json:"height"`
	Interactive       bool      `json:"interactive,omitempty"`
	DisabledStyle     string    `json:"disabled_style_digest,omitempty"`
	Enabled           bool      `json:"enabled,omitempty"`
	TabReachable      bool      `json:"tab_reachable,omitempty"`
	Ancestors         string    `json:"ancestor_digest,omitempty"`
	Foreground        string    `json:"foreground,omitempty"`
	Background        string    `json:"background,omitempty"`
	ContrastReason    string    `json:"contrast_reason,omitempty"`
	Ratio             float64   `json:"contrast,omitempty"`
	Threshold         float64   `json:"threshold,omitempty"`
	Missing           []string  `json:"witness_refusals,omitempty"`
	Removals          []Removal `json:"removals,omitempty"`
}

type Removal struct {
	Rule        string   `json:"rule"`
	Property    string   `json:"property"`
	Declaration string   `json:"declaration"`
	Render      string   `json:"render"`
	Unchanged   bool     `json:"unchanged,omitempty"`
	Winner      string   `json:"winning_rule,omitempty"`
	AlsoSetBy   []string `json:"also_set_by,omitempty"`
}

func (m *StateMeasurement) SetContrast(fg, bg string, size, weight float64) {
	a, b := normalizeVarValue(fg), normalizeVarValue(bg)
	ratio := contrastRatio(a, b)
	if ratio == 0 || size <= 0 || weight <= 0 {
		return
	}
	m.Foreground, m.Background, m.Ratio, m.Threshold = a, b, ratio, 4.5
	if size >= 24 || weight >= 700 && size >= 14*96.0/72 {
		m.Threshold = 3
	}
}

func (m *StateMeasurement) valid() bool {
	if m == nil {
		return true
	}
	if !(m.Width > 0 && m.Height > 0 && m.Width <= 10000 && m.Height <= 10000) || m.Ancestors != "" && !stateShotRe.MatchString(m.Ancestors) || len(m.Missing) > MaxMatchedRules || len(m.Removals) > MaxEvidence {
		return false
	}
	if m.DisabledStyle != "" && !stateShotRe.MatchString(m.DisabledStyle) {
		return false
	}
	if !boundedText(m.ContrastReason, 128) || m.Ratio != 0 && (m.ContrastReason != "" || m.Threshold != 3 && m.Threshold != 4.5 || m.Ratio != contrastRatio(m.Foreground, m.Background)) {
		return false
	}
	for _, reason := range m.Missing {
		if !boundedText(reason, 214) || !strings.HasPrefix(reason, "not_rendered: needs ") {
			return false
		}
	}
	for _, r := range m.Removals {
		if !boundedText(r.Winner, MaxSelectorLen) || !boundedText(r.Rule, MaxSelectorLen) || !boundedText(r.Property, 200) || !boundedText(r.Declaration, 1024) || !boundedText(r.Render, 214) || r.Unchanged && r.Render != "pure" {
			return false
		}
		for _, s := range r.AlsoSetBy {
			if !boundedText(s, MaxSelectorLen) {
				return false
			}
		}
	}
	return true
}

const ObservationLimits = "Property-only changes, canvas drawing and later reactions may escape observation."

func (f Finding) valid(records []Evidence) bool {
	if !boundedText(f.Winner, MaxSelectorLen) || !boundedText(f.Condition, MaxEvidenceBytes/2) || !boundedText(f.ID, 64) || !boundedText(f.Status, 24) || !boundedText(f.Severity, 16) {
		return false
	}
	if !boundedText(f.Source, 512) || !boundedText(f.Next, 2048) || !boundedText(f.BaseMeasured, 512) || !boundedText(f.Measured, 512) || !boundedText(f.Required, 512) || f.Line < 0 || len(f.Affected.Names) > 3 || f.Untested != nil && len(f.Untested.Names) > 3 || !f.Edit.valid("declaration", "rule") {
		return false
	}
	if f.Kind == "" || !boundedText(f.Kind, 64) || f.Message == "" || !boundedText(f.Message, 8192) || f.Contract == "" || !boundedText(f.Contract, 2048) || !boundedText(f.Rule, MaxSelectorLen) || !boundedText(f.Declaration, 1024) {
		return false
	}
	for _, s := range f.AlsoSetBy {
		if !boundedText(s, MaxSelectorLen) {
			return false
		}
	}
	if len(f.Evidence) == 0 && f.Kind != "not_in_model" {
		return false
	}
	for _, i := range f.Evidence {
		if i < 0 || i >= len(records) || f.Kind != "no_match" && records[i].Render != "pure" {
			return false
		}
	}
	raw, err := json.Marshal(f)
	return err == nil && len(raw) <= MaxEvidenceBytes
}

func (g *StateGraph) validFindings() bool {
	total := 0
	for family, list := range g.Reviews {
		rows, _ := g.FamilyEvidence(family)
		if len(list) > MaxEvidence*2 {
			return false
		}
		for _, r := range list {
			if !validChanges(r.Measurements, r.Previous, r.Rechecked) || !boundedText(r.Rule, MaxSelectorLen) || !boundedText(r.Kind, 64) || !boundedText(r.ID, 64) || (r.Status != "resolved" && r.Status != "not rechecked") || r.Rechecked != len(r.Evidence) || r.Previous < r.Rechecked || r.Status == "resolved" && (r.Rechecked == 0 || r.Rechecked != r.Previous) {
				return false
			}
			for _, i := range r.Evidence {
				if i < 0 || i >= len(rows) || rows[i].Render != "pure" {
					return false
				}
			}
		}
	}
	for id, fs := range g.Findings {
		if g.Skipped[id] == nil || len(fs) > MaxEvidence*2 {
			return false
		}
		records, _ := g.FamilyEvidence(id)
		for _, f := range fs {
			if !f.valid(records) {
				return false
			}
		}
	}
	for _, counts := range g.Skipped {
		if counts.StateCoverage == nil || counts.Checks == nil {
			continue
		}
		c := counts.Checks
		if c.Removals < 0 || c.Removals+counts.Planned > MaxEvidence || counts.CheckBudget > 0 && c.Removals+counts.Planned > counts.CheckBudget || c.RemovalSkipped < 0 || c.RemovalFailed < 0 || c.RemovalFailed > c.Removals || c.Undetermined < 0 || c.Undetermined > counts.RenderedPure || c.UnusedHere < 0 || c.FindingsCut < 0 {
			return false
		}
		total += counts.Planned + c.Removals
	}
	return total <= MaxEvidence
}

// Coalesce the same issue across variants without losing any of the pairs.
func (g *StateGraph) Report(id string, records []Evidence, f Finding) {
	if g.Findings == nil {
		g.Findings = map[string][]Finding{}
	}
	cut := func() {
		counts := g.counts(id)
		if counts.StateCoverage == nil {
			counts.StateCoverage = &StateCoverage{}
		}
		if counts.Checks == nil {
			counts.Checks = &StateChecks{}
		}
		counts.Checks.FindingsCut++
	}
	// Validate indices before looking up attribution on the supplied rows.
	if !f.valid(records) {
		cut()
		return
	}
	f.describe(id, records)
	fs := g.Findings[id]
	for i, prior := range fs {
		if prior.ID != f.ID || prior.Kind != f.Kind || prior.Message != f.Message && f.Kind != "target_size" || prior.Rule != f.Rule || prior.Contract != f.Contract || !slices.Equal(prior.AlsoSetBy, f.AlsoSetBy) {
			continue
		}
		if f.Kind == "target_size" && prior.Measured != f.Measured && len(f.Evidence) >= 2 && len(prior.Evidence) >= 2 {
			// Keep the smallest target as the representative measurement.
			size := func(i int) float64 {
				m := records[i].Measurement
				if m == nil {
					return math.Inf(1)
				}
				return min(m.Width, m.Height)
			}
			if size(f.Evidence[1]) < size(prior.Evidence[1]) {
				prior, f = f, prior
			}
		}
		for _, index := range f.Evidence {
			if !slices.Contains(prior.Evidence, index) {
				prior.Evidence = append(prior.Evidence, index)
			}
		}
		prior.examples(records)
		if prior.valid(records) {
			fs[i] = prior
			return
		}
		break
	}
	if len(fs) >= MaxEvidence*2 || !f.valid(records) {
		cut()
		return
	}
	at := len(fs)
	if f.Severity == "high" {
		for at > 0 && fs[at-1].Severity != "high" {
			at--
		}
	}
	g.Findings[id] = slices.Insert(fs, at, f)
}

func StateLabel(a Assignment) string {
	var parts []string
	for _, pair := range a {
		name := strings.TrimPrefix(strings.TrimPrefix(pair, "self."), "pseudo.")
		if attr, ok := strings.CutPrefix(name, "attr."); ok {
			name = "[" + strings.Replace(attr, "==", "=", 1) + "]"
		}
		if class, ok := strings.CutPrefix(name, "class."); ok {
			name = "." + class
		}
		parts = append(parts, strings.TrimSuffix(name, "=on"))
	}
	return strings.Join(parts, " + ")
}

func (g *StateGraph) StateGap() string {
	if g == nil {
		return ""
	}
	return g.Total().Breakdown()
}

// State-only candidates use the same roles, proximity and use ratios as
// the base library. Never promote a synthetic intervention to an anchor.
func (s *Summary) StateOutliers(g *StateGraph) {
	type key struct{ kind, value string }
	lists := map[string][]Token{"color": s.Colors, "radius": s.Radii, "font_size": s.FontSizes, "spacing": s.Spacing}
	base := map[key]bool{}
	for kind, list := range lists {
		for _, t := range list {
			base[key{kind, t.Value}] = true
		}
	}
	visit := func(e Evidence, fn func(key, string)) {
		for prop, v := range e.Longhands {
			kind, role := "", ""
			switch {
			case prop == "color":
				kind, role = "color", "text"
			case prop == "background-color":
				kind, role = "color", "background"
			case strings.HasPrefix(prop, "border-") && strings.HasSuffix(prop, "-color"):
				kind, role = "color", "border"
			case strings.HasPrefix(prop, "border-") && strings.HasSuffix(prop, "-radius"):
				kind = "radius"
			case strings.HasPrefix(prop, "padding-"):
				kind = "spacing"
			case prop == "font-size":
				kind = "font_size"
			default:
				continue
			}
			v = normalizeVarValue(v)
			if kind == "color" && !hexRe.MatchString(v) || kind != "color" && math.IsNaN(px(v)) {
				continue
			}
			fn(key{kind, v}, role)
		}
	}
	// Count a spacing choice once per observed example. Multiple sides
	// and repeated interventions on that example are not independent uses.
	spacingUses := map[key]map[ExampleIdentity]bool{}
	for _, e := range g.Evidence {
		if len(e.Assignment) == 0 {
			visit(e, func(k key, _ string) { base[k] = true })
		} else if g.Eligible(e) {
			visit(e, func(k key, _ string) {
				if k.kind != "spacing" {
					return
				}
				if spacingUses[k] == nil {
					spacingUses[k] = map[ExampleIdentity]bool{}
				}
				spacingUses[k][e.Example] = true
			})
		}
	}
	for id := range g.Dimensions {
		records, _ := g.FamilyEvidence(id)
		for i, e := range records {
			if !g.Eligible(e) || len(e.Assignment) == 0 {
				continue
			}
			var found []Finding
			visit(e, func(k key, role string) {
				if base[k] || s.declared[k.value] {
					return
				}
				v := Token{Value: k.value, Uses: max(1, len(spacingUses[k])), Roles: map[string]int{role: 1}}
				anchor, _, ok := nearestAnchor(lists[k.kind], v, func(a, b Token) float64 {
					if k.kind != "color" {
						return tokenDistance(k.kind, a, b)
					}
					return nearColorDistance(a, b)
				})
				if ok {
					found = append(found, Finding{Kind: "off_system", Measured: k.value, Required: anchor.Value, Evidence: []int{i}, Message: fmt.Sprintf("In %s, %s %s is near the system value %s.", StateLabel(e.Assignment), k.kind, k.value, anchor.Value), Contract: "Only in non-base evidence, absent from declared tokens and near a same-role library anchor by the outlier thresholds."})
				}
			})
			slices.SortFunc(found, func(a, b Finding) int { return strings.Compare(a.Message, b.Message) })
			for _, f := range found {
				g.Report(id, records, f)
			}
		}
	}
}

func (g *StateGraph) Eligible(e Evidence) bool {
	if e.Render != "pure" || e.Measurement == nil {
		return false
	}
	if e.Intent == "probe" {
		return true
	}
	for _, pair := range e.Assignment {
		if !slices.ContainsFunc(g.Dimensions[e.Example.Family], func(d Dimension) bool {
			return strings.HasPrefix(pair, StatePair(d.ID, "")) && (d.Confidence == "high" || d.Confidence == "medium")
		}) {
			return false
		}
	}
	return true
}
