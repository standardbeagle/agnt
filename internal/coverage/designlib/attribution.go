package designlib

import (
	"fmt"
	"slices"
	"strings"
	"unicode"
)

// A finding can include partners, bases and several failing interventions.
// Only the actual failures are obligations on the next crawl.
func (f Finding) targets(records []Evidence) []int {
	var out []int
	for n, i := range f.Evidence {
		e := records[i]
		if f.Kind == "contrast" && (e.Measurement == nil || e.Measurement.Ratio <= 0 || e.Measurement.Ratio >= e.Measurement.Threshold) {
			continue
		}
		if f.Kind == "rule_no_effect" && n%2 == 0 {
			continue
		}
		if f.Kind == "forced_colours" && (e.Assignment.Value("media.forced-colors") != "active" || e.Assignment.Value("self.keyboard-focus") != "on") {
			continue
		}
		if f.Kind == "target_size" {
			if m := e.Measurement; m != nil && (m.Width < 24 || m.Height < 24) {
				out = append(out, i)
			}
			continue
		}
		if len(e.Assignment) > 0 {
			out = append(out, i)
		}
	}
	return out
}

// References assigns roles relative to this finding. A base target-size
// violation is itself a failing state, not a comparison baseline.
func (f Finding) References(records []Evidence) (baseline, state []string, affected Examples) {
	baseline, state = []string{}, []string{}
	targets := f.targets(records)
	for _, i := range f.Evidence {
		if !slices.Contains(targets, i) {
			baseline = append(baseline, records[i].StableID())
		}
	}
	seen := map[ExampleIdentity]bool{}
	for _, i := range targets {
		e := records[i]
		state = append(state, e.StableID())
		if !seen[e.Example] {
			affected.Count++
			affected.Names = append(affected.Names, e.Name())
			seen[e.Example] = true
		}
	}
	return
}

// EvidencePair names the two renders behind a finding on one example.
type EvidencePair struct {
	Example string `json:"example"`
	Base    string `json:"base,omitempty"`
	State   string `json:"state"`
}

// Pairs matches each failing render with the render it is compared against.
func (f Finding) Pairs(records []Evidence) []EvidencePair {
	var out []EvidencePair
	targets := f.targets(records)
	for _, i := range targets {
		e := records[i]
		p := EvidencePair{Example: e.Name(), State: e.StableID()}
		conditions := -1
		for _, j := range f.Evidence {
			b := records[j]
			if slices.Contains(targets, j) || b.Example != e.Example || f.Kind == "forced_colours" && b.Assignment.Value("self.keyboard-focus") == "on" {
				continue
			}
			if len(b.Assignment) > conditions {
				p.Base, conditions = b.StableID(), len(b.Assignment)
			}
		}
		out = append(out, p)
	}
	return out
}
func (f *Finding) examples(records []Evidence) {
	_, _, f.Affected = f.References(records)
	if f.Affected.Count > 3 {
		f.Affected.Names = f.Affected.Names[:3]
		f.Affected.Truncated = true
	}
}

func (f *Finding) describe(family string, records []Evidence) {
	f.examples(records)
	f.Severity = "review"
	switch f.Kind {
	case "contrast", "no_visible_focus", "forced_colours":
		f.Severity = "high"
	}
	base, e := f.pair(records)
	prop := ""
	if f.Kind != "no_match" && f.Kind != "not_in_model" {
		prop = f.attribute(base, e)
	}
	selector := f.Rule
	if selector == "" {
		selector = e.Example.Selector
	}
	if selector == "" {
		selector = "the control"
	}
	f.measure(base, e)
	switch f.Kind {
	case "contrast":
		f.Next = "Adjust the foreground or background of " + selector + " to meet the contrast minimum."
	case "no_visible_focus":
		f.Next = "Add a :focus-visible outline to " + strings.TrimSuffix(strings.TrimSuffix(selector, ":focus-visible"), ":focus") + "."
	case "forced_colours":
		f.Next = "Use a system-color focus outline in forced colors on " + selector + "."
	case "disabled_looks_enabled":
		f.Next = "Check the disabled styling on " + selector + "."
	case "target_size":
		f.Next = "Increase the minimum size or padding on " + selector + "."
	case "off_system":
		f.Next = "Check " + selector + " against the token scale."
	case "not_in_model":
		f.Next = "Check the model binding before removing " + selector + "."
	case "rule_no_effect", "declaration_no_effect":
		f.Next = "Check overrides and descendants before removing " + selector + "."
	}
	// Name the file to edit only once the map, text and file agree.
	if p := f.Where().Edit; p != "" && f.Next != "" && len(f.Next)+len(p) < 2000 {
		if f.Kind == "no_match" {
			f.Next += " The rule is at " + p + "."
		} else {
			f.Next += " Edit " + p + "."
		}
	}
	// Neither measured ratios nor evidence order nor source line numbers
	// define identity. A modifier may be synthetic on one example and native
	// on another. Group those by the interaction and declaration.
	condition := matrixState(e.Assignment)
	if f.Condition != "" {
		condition = f.Condition
	}
	if f.Kind == "no_match" {
		condition = f.Required
	}
	if f.Kind == "off_system" {
		condition = f.Message
	}
	if f.Kind == "declaration_no_effect" {
		prop, _, _ = strings.Cut(f.Declaration, ":")
	}
	f.ID = stableID(family, f.Kind, selector, prop, condition)
}

// Match authored declarations to the measured property change. A focus
// reset is special: the failure is precisely the absence of a delta.
// Prefer newly matched rules and avoid claiming to reconstruct the cascade.
func (f *Finding) attribute(base, e Evidence) string {
	diff := Diff(base, e)
	best := -1
	var rule MatchedRule
	var chosen Declaration
	for _, r := range e.MatchedRules {
		if r.PseudoElement != "" || f.Rule != "" && f.Rule != r.Selector && !strings.HasSuffix(f.Rule, " "+r.Selector) {
			continue
		}
		added := !slices.ContainsFunc(base.MatchedRules, r.SameSelector)
		for _, d := range r.Declarations {
			p := d.Property
			_, changed := diff[p]
			if p == "background" {
				_, changed = diff["background-color"]
			}
			if p == "padding" {
				for k := range diff {
					changed = changed || strings.HasPrefix(k, "padding-")
				}
			}
			switch f.Kind {
			case "contrast":
				if !changed || p != "color" && p != "background" && p != "background-color" {
					continue
				}
			case "no_visible_focus", "forced_colours":
				if !strings.HasPrefix(p, "outline") && p != "box-shadow" {
					continue
				}
			case "disabled_looks_enabled":
				if !added || !slices.Contains([]string{"color", "background", "background-color", "opacity", "filter", "cursor"}, p) {
					continue
				}
			case "target_size":
				if !changed && len(e.Assignment) > 0 || !(strings.Contains(p, "width") || strings.Contains(p, "height") || strings.HasPrefix(p, "padding") || p == "font-size") {
					continue
				}
			case "off_system":
				if !changed || normalizeVarValue(e.Longhands[p]) != f.Measured {
					continue
				}
			case "declaration_no_effect":
				if !strings.HasPrefix(f.Declaration, p+":") {
					continue
				}
			}
			score := 0
			if added {
				score += 4
			}
			if changed {
				score++
			}
			if p == "outline" || p == "outline-style" || p == "outline-width" {
				score += 2
			}
			if p == "color" || p == "background-color" {
				if normalizeVarValue(d.Value) == normalizeVarValue(e.Longhands[p]) {
					score += 3
				}
			}
			if score >= best {
				best = score
				rule = r
				chosen = d
			}
		}
	}
	if best < 0 {
		// A single new selector still identifies where to inspect even
		// if Chrome supplied no declaration ranges.
		if f.Rule == "" {
			var candidates []MatchedRule
			for _, r := range e.MatchedRules {
				if r.PseudoElement == "" && !slices.ContainsFunc(base.MatchedRules, r.SameSelector) {
					candidates = append(candidates, r)
				}
			}
			if len(candidates) == 1 {
				f.Rule = candidates[0].Selector
				f.Source = candidates[0].SourceFile
				f.Line = candidates[0].Line
				f.Edit = candidates[0].Edit
			}
		}
		return ""
	}
	if f.Rule == "" {
		f.Rule = rule.Selector
	}
	if f.Declaration == "" {
		f.Declaration = chosen.Property + ": " + chosen.Value
	}
	f.Source = rule.SourceFile
	f.Line = chosen.Line
	f.Edit = chosen.Edit
	if f.Line == 0 {
		f.Line = rule.Line
	}
	if f.Edit == nil {
		f.Edit = rule.Edit
	}
	return chosen.Property
}

// pair is the last cited example and what it is compared with.
func (f Finding) pair(records []Evidence) (base, e Evidence) {
	if len(f.Evidence) == 0 {
		return base, e
	}
	e = records[f.Evidence[len(f.Evidence)-1]]
	if len(f.Evidence) > 1 {
		return records[f.Evidence[len(f.Evidence)-2]], e
	}
	for _, candidate := range records {
		if candidate.Example == e.Example && len(candidate.Assignment) == 0 && candidate.Origin == "rendered" {
			return candidate, e
		}
	}
	return base, e
}

const nearestToken = "the nearest system token if a match is intended"

// measure states what was found and what is expected for one pair.
func (f *Finding) measure(base, e Evidence) {
	size := func(m *StateMeasurement) string { return fmt.Sprintf("%.1f × %.1f CSS px", m.Width, m.Height) }
	switch f.Kind {
	case "contrast":
		f.BaseMeasured = ""
		if m := base.Measurement; m != nil && m.Ratio > 0 {
			f.BaseMeasured = fmt.Sprintf("%.2f:1", m.Ratio)
		}
		if m := e.Measurement; m != nil {
			f.Measured = fmt.Sprintf("%.2f:1", m.Ratio)
			f.Required = fmt.Sprintf("%.2f:1", m.Threshold)
		}
	case "no_visible_focus", "forced_colours":
		f.Measured, f.Required = "identical to base", "a visible change"
	case "disabled_looks_enabled":
		f.Measured, f.Required = "identical to base", "a distinct disabled appearance if intended"
	case "target_size":
		f.BaseMeasured = ""
		if m := base.Measurement; m != nil && len(e.Assignment) > 0 {
			f.BaseMeasured = size(m)
		}
		if m := e.Measurement; m != nil {
			f.Measured = size(m)
		}
		f.Required = "24 × 24 CSS px unless exempt"
	case "off_system":
		if f.Required == "" {
			f.Required = nearestToken
		}
	case "not_in_model":
		f.Measured, f.Required = "no model binding", "a reachable value"
	case "rule_no_effect", "declaration_no_effect":
		f.Measured, f.Required = "no tracked or visible change", "an observable effect if intended"
	}
}

// PairMeasurement is the finding's measurement line for one pair.
func (f Finding) PairMeasurement(base, e Evidence) string {
	f.measure(base, e)
	return f.line(e)
}

// MeasurementLine gives base, state and expectation in one shape, such as
// "Base 15.52:1 · Hover 1.80:1 · Minimum 4.50:1".
func (f Finding) MeasurementLine(records []Evidence) string {
	_, e := f.pair(records)
	return f.line(e)
}

func (f Finding) line(e Evidence) string {
	if f.Measured == "" {
		return ""
	}
	if f.Kind == "no_match" {
		if f.Required == "" {
			return f.Measured
		}
		return f.Measured + " · Requires " + f.Required
	}
	var parts []string
	if f.BaseMeasured != "" {
		parts = append(parts, "Base "+f.BaseMeasured)
	}
	state := []rune(matrixState(e.Assignment))
	if len(state) > 0 {
		state[0] = unicode.ToUpper(state[0])
	}
	parts = append(parts, string(state)+" "+f.Measured)
	if f.Required != "" {
		label := "Expected "
		switch {
		case f.Kind == "contrast" || f.Kind == "target_size":
			label = "Minimum "
		case f.Kind == "off_system" && f.Required != nearestToken:
			label = "Nearest system token "
		}
		parts = append(parts, label+f.Required)
	}
	return strings.Join(parts, " · ")
}
