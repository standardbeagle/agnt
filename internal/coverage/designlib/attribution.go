package designlib

import (
	"fmt"
	"slices"
	"strings"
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
	var e, base Evidence
	if len(f.Evidence) > 0 {
		e = records[f.Evidence[len(f.Evidence)-1]]
		if len(f.Evidence) > 1 {
			base = records[f.Evidence[len(f.Evidence)-2]]
		} else {
			for _, candidate := range records {
				if candidate.Example == e.Example && len(candidate.Assignment) == 0 && candidate.Origin == "rendered" {
					base = candidate
					break
				}
			}
		}
	}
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
	switch f.Kind {
	case "contrast":
		if m := e.Measurement; m != nil {
			f.Measured = fmt.Sprintf("%.2f:1", m.Ratio)
			f.Required = fmt.Sprintf("%.2f:1", m.Threshold)
		}
		f.Next = "Adjust the foreground or background of " + selector + " to meet the contrast minimum."
	case "no_visible_focus":
		f.Measured = "No outline or visible change"
		f.Required = "Visible keyboard focus"
		f.Next = "Add a :focus-visible outline to " + strings.TrimSuffix(strings.TrimSuffix(selector, ":focus-visible"), ":focus") + "."
	case "forced_colours":
		f.Measured = "Identical focus and base appearance"
		f.Required = "Visible focus in forced colors"
		f.Next = "Use a system-color focus outline in forced colors on " + selector + "."
	case "disabled_looks_enabled":
		f.Measured = "Identical enabled and disabled appearance"
		f.Required = "Distinct disabled treatment if intended"
		f.Next = "Check the disabled styling on " + selector + "."
	case "target_size":
		if m := e.Measurement; m != nil {
			f.Measured = fmt.Sprintf("%.1f × %.1f CSS px", m.Width, m.Height)
		}
		f.Required = "24 × 24 CSS px unless exempt"
		f.Next = "Increase the minimum size or padding on " + selector + "."
	case "off_system":
		if f.Required == "" {
			f.Required = "Nearest system token if intentional match"
		}
		f.Next = "Check " + selector + " against the token scale."
	case "not_in_model":
		f.Measured = "No model binding"
		f.Required = "Reachable value"
		f.Next = "Check the model binding before removing " + selector + "."
	case "rule_no_effect", "declaration_no_effect":
		f.Measured = "No tracked or visible change"
		f.Required = "An observable effect if intended"
		f.Next = "Check overrides and descendants before removing " + selector + "."
	}
	// Name the file to edit only once the map, text and file agree.
	if p := f.Edit.Label(); p != "" && f.Next != "" && len(f.Next)+len(p) < 2000 {
		f.Next += " Edit " + p + "."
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
