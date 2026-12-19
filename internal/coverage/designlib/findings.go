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
	Kind        string   `json:"kind"`
	Message     string   `json:"message"`
	Contract    string   `json:"contract"`
	Evidence    []int    `json:"evidence"`
	Rule        string   `json:"rule,omitempty"`
	Declaration string   `json:"declaration,omitempty"`
	AlsoSetBy   []string `json:"also_set_by,omitempty"`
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
	Width          float64   `json:"width"`
	Height         float64   `json:"height"`
	Interactive    bool      `json:"interactive,omitempty"`
	DisabledStyle  string    `json:"disabled_style_digest,omitempty"`
	Enabled        bool      `json:"enabled,omitempty"`
	TabReachable   bool      `json:"tab_reachable,omitempty"`
	Ancestors      string    `json:"ancestor_digest,omitempty"`
	Foreground     string    `json:"foreground,omitempty"`
	Background     string    `json:"background,omitempty"`
	ContrastReason string    `json:"contrast_reason,omitempty"`
	Ratio          float64   `json:"contrast,omitempty"`
	Threshold      float64   `json:"threshold,omitempty"`
	Missing        []string  `json:"witness_refusals,omitempty"`
	Removals       []Removal `json:"removals,omitempty"`
}

type Removal struct {
	Rule        string   `json:"rule"`
	Property    string   `json:"property"`
	Declaration string   `json:"declaration"`
	Render      string   `json:"render"`
	Unchanged   bool     `json:"unchanged,omitempty"`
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
	if !(m.Width > 0 && m.Height > 0 && m.Width <= 10000 && m.Height <= 10000) || m.Ancestors != "" && !stateShotRe.MatchString(m.Ancestors) || len(m.Missing) > MaxMatchedRules || len(m.Removals) > MaxFamilyEvidence {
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
		if !boundedText(r.Rule, MaxSelectorLen) || !boundedText(r.Property, 200) || !boundedText(r.Declaration, 1024) || !boundedText(r.Render, 214) || r.Unchanged && r.Render != "pure" {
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
	for id, fs := range g.Findings {
		if g.Skipped[id] == nil || len(fs) > MaxFamilyEvidence*2 {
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
		if c.Removals < 0 || c.Removals+counts.Planned > MaxFamilyEvidence || c.RemovalSkipped < 0 || c.RemovalFailed < 0 || c.RemovalFailed > c.Removals || c.Undetermined < 0 || c.Undetermined > counts.RenderedPure || c.UnusedHere < 0 || c.FindingsCut < 0 {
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
	fs := g.Findings[id]
	for i, prior := range fs {
		if prior.Kind != f.Kind || prior.Message != f.Message || prior.Rule != f.Rule || prior.Contract != f.Contract || !slices.Equal(prior.AlsoSetBy, f.AlsoSetBy) {
			continue
		}
		for _, index := range f.Evidence {
			if !slices.Contains(prior.Evidence, index) {
				prior.Evidence = append(prior.Evidence, index)
			}
		}
		if prior.valid(records) {
			fs[i] = prior
			return
		}
		break
	}
	if len(fs) >= MaxFamilyEvidence*2 || !f.valid(records) {
		g.Skipped[id].Checks.FindingsCut++
		return
	}
	g.Findings[id] = append(fs, f)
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
	var n, u, unused, removed, skipped, failed, cut, measured int
	checked := false
	for id, counts := range g.Skipped {
		if counts.StateCoverage == nil || counts.Checks == nil {
			continue
		}
		c := counts.Checks
		checked = true
		measured += counts.RenderedPure
		for _, v := range counts.RenderedImpure {
			measured += v
		}
		n += len(g.Findings[id])
		u += c.Undetermined
		unused += c.UnusedHere
		removed += c.Removals
		skipped += c.RemovalSkipped
		failed += c.RemovalFailed
		cut += c.FindingsCut
	}
	if !checked {
		return ""
	}
	return fmt.Sprintf("States · %d rendered · %d findings · %d unused here · %d contrast undetermined · %d removals (%d failed, %d skipped) · %d findings omitted", measured, n, unused, u, removed, failed, skipped, cut)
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
	for _, e := range g.Evidence {
		if len(e.Assignment) == 0 {
			visit(e, func(k key, _ string) { base[k] = true })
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
				v := Token{Value: k.value, Uses: 1, Roles: map[string]int{role: 1}}
				anchor, _, ok := nearestAnchor(lists[k.kind], v, func(a, b Token) float64 {
					if k.kind != "color" {
						return lengthDistance(k.kind, px(a.Value), px(b.Value))
					}
					return nearColorDistance(a, b)
				})
				if ok {
					found = append(found, Finding{Kind: "off_system", Evidence: []int{i}, Message: fmt.Sprintf("In %s, %s %s is near the system value %s.", StateLabel(e.Assignment), k.kind, k.value, anchor.Value), Contract: "Only in non-base evidence, absent from declared tokens and near a same-role library anchor by the outlier thresholds."})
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
