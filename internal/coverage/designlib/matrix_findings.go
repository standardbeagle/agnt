package designlib

import (
	"fmt"
	"slices"
	"strings"
)

type matrixFinding struct {
	Finding
	Links                        []matrixLink
	Severity, Title, Description string
	State, Selector              string
	Primary                      matrixLink
	BaseCell, StateCell          matrixCell
	Subject                      string
}

func shotURL(record Evidence) string {
	if record.Shot == "" {
		return ""
	}
	return ShotsPath + record.Shot + ".png"
}

// A report can coalesce many pairs, including both an existing variant
// and a synthetic modifier. Show a direct example when possible. Keep
// every original evidence link and the precise claim in the disclosure.
func describeFinding(f Finding, records []Evidence, bases map[ExampleIdentity]Evidence, component Component) matrixFinding {
	id := component.Family
	card := matrixFinding{Finding: f, Severity: "Review", Title: strings.ReplaceAll(f.Kind, "_", " "), Description: f.Message, Selector: f.Rule}
	selected := -1
	uses := map[string]int{}
	for _, v := range component.Variants {
		uses[v.FP] = v.Uses
	}
	for _, i := range f.Evidence {
		link := matrixLink{Label: fmt.Sprintf("#%d", i+1), Href: fmt.Sprintf("?matrix=%s#record-%d", id, i+1)}
		card.Links = append(card.Links, link)
		e := records[i]
		if f.Kind == "contrast" && (e.Measurement == nil || e.Measurement.Ratio == 0 || e.Measurement.Ratio >= e.Measurement.Threshold) {
			continue
		}
		if f.Kind == "forced_colours" && (e.Assignment.Value("media.forced-colors") != "active" || e.Assignment.Value("self.keyboard-focus") != "on") {
			continue
		}
		if f.Kind == "no_visible_focus" && len(e.Assignment) == 0 {
			continue
		}
		if selected < 0 || f.Kind == "no_visible_focus" && uses[e.Example.BaseFP] > uses[records[selected].Example.BaseFP] || len(records[selected].Assignment) == 0 || (f.Kind == "contrast" && len(e.Assignment) < len(records[selected].Assignment)) {
			selected, card.Primary = i, link
		}
	}
	if f.Kind == "rule_no_effect" && len(f.Evidence) >= 2 {
		selected, card.Primary = f.Evidence[1], card.Links[1]
	}
	var m *StateMeasurement
	if selected >= 0 {
		e := records[selected]
		base := bases[e.Example]
		m = e.Measurement
		card.Subject = component.VariantName(e)
		if e.Label != "" {
			card.Subject += " · " + e.Label
		}
		card.BaseCell = matrixCell{Number: slices.IndexFunc(records, func(row Evidence) bool {
			return row.Example == e.Example && row.Origin == "rendered" && len(row.Assignment) == 0
		}) + 1, ShotURL: shotURL(base), Label: "Base"}
		card.StateCell = matrixCell{Number: selected + 1, ShotURL: shotURL(e), Label: matrixState(e.Assignment)}
		card.State = matrixState(e.Assignment)
		// Newly matched selectors are evidence, not proof of cascade order.
		if card.Selector == "" {
			var rules []string
			for _, rule := range e.MatchedRules {
				if !slices.ContainsFunc(base.MatchedRules, rule.SameSelector) {
					rules = append(rules, rule.Selector)
				}
			}
			card.Selector = strings.Join(rules, ", ")
		}
	}
	switch f.Kind {
	case "contrast":
		card.Severity, card.Title = "High", "Text contrast falls below the minimum"
		if m != nil {
			card.Description = fmt.Sprintf("%.2f:1 vs %.1f:1 required for this text.", m.Ratio, m.Threshold)
		}
	case "no_visible_focus":
		card.Severity, card.Title = "High", "No visible keyboard focus"
		card.Description = "No change was visible around the control. Check for a scripted indicator or one outside the preview."
	case "no_match":
		card.Title = "Selector didn’t match"
		card.Description = fmt.Sprintf("No match on %d tested examples. Other examples may differ.", len(f.Evidence))
		if len(f.Evidence) == 1 {
			card.Description = "No match on the one tested example. Other examples may differ."
		}
		if selected >= 0 && len(f.Evidence) == 1 {
			reason := records[selected].Render
			if m != nil && len(m.Missing) == 1 {
				reason = m.Missing[0]
			}
			if ancestor, ok := strings.CutPrefix(reason, "not_rendered: needs ancestor "); ok {
				card.Description = fmt.Sprintf("The one tested example has no %s ancestor. Other examples may differ.", ancestor)
			}
		}
	case "forced_colours":
		card.Severity, card.Title = "High", "Focus disappears in forced colours"
	case "disabled_looks_enabled":
		card.Title = "Disabled control looks enabled"
	case "target_size":
		card.Title = "Target falls below 24 × 24 CSS pixels"
	case "rule_no_effect":
		card.Title = "Rule made no visible change"
	case "declaration_no_effect":
		card.Title = "Removing this declaration made no visible change"
	case "not_in_model":
		card.Title = "Rule uses a state outside the model"
	case "off_system":
		card.Title = "Value differs from a nearby design token"
	}
	return card
}
