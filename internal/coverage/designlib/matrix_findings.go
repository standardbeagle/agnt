package designlib

import (
	"fmt"
	"slices"
	"strings"
)

const ContextFindingTitle = "Rule not tested in its context"

func (f Finding) ShortLabel() string {
	switch f.Kind {
	case "contrast":
		return "Contrast " + f.Measured
	case "no_visible_focus":
		return "No visible focus"
	case "no_match":
		return ContextFindingTitle
	case "forced_colours":
		return "Focus lost"
	case "disabled_looks_enabled":
		return "Looks enabled"
	case "target_size":
		return "Small target"
	default:
		return strings.ReplaceAll(f.Kind, "_", " ")
	}
}

// Title is the finding's heading on pages, in DESIGN.md and in MCP rows.
func (f Finding) Title() string {
	switch f.Kind {
	case "no_match":
		return ContextFindingTitle
	case "contrast":
		return "Text contrast falls below the minimum"
	case "no_visible_focus":
		return "No visible keyboard focus"
	case "forced_colours":
		return "Focus disappears in forced colors"
	case "disabled_looks_enabled":
		return "Disabled control looks enabled"
	case "target_size":
		return "Target is smaller than 24 × 24 CSS pixels"
	case "rule_no_effect":
		return "Rule made no visible change"
	case "declaration_no_effect":
		return "Removing this declaration made no visible change"
	case "not_in_model":
		return "Rule uses a state outside the model"
	case "off_system":
		return "Value differs from a nearby design token"
	}
	return strings.ReplaceAll(f.Kind, "_", " ")
}

type matrixFinding struct {
	Baseline bool
	Finding
	Links                        []matrixLink
	Severity, Title, Description string
	Measurement                  string
	State, Selector              string
	Primary                      matrixLink
	BaseCell, StateCell          matrixCell
	Subject                      string
	NeedsFullCrawl               string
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
	f.Status = OpenStatus(f.Status)
	card := matrixFinding{Finding: f, Severity: "Review", Title: strings.ReplaceAll(f.Kind, "_", " "), Description: f.Message, Selector: f.Rule}
	selected := -1
	uses := map[string]int{}
	for _, v := range component.Variants {
		uses[v.FP] = v.Uses
	}
	for _, i := range f.Evidence {
		ref := records[i].StableID()
		link := matrixLink{Label: records[i].Name() + " · " + matrixState(records[i].Assignment), Raw: "#" + ref, Href: fmt.Sprintf("?matrix=%s#%s", id, ref)}
		card.Links = append(card.Links, link)
		e := records[i]
		if f.Kind == "contrast" && (e.Measurement == nil || e.Measurement.Ratio == 0 || e.Measurement.Ratio >= e.Measurement.Threshold) {
			continue
		}
		if f.Kind == "forced_colours" && (e.Assignment.Value("media.forced-colors") != "active" || e.Assignment.Value("self.keyboard-focus") != "on") {
			continue
		}
		if f.Kind == "target_size" && (e.Measurement == nil || e.Measurement.Height >= 24 && e.Measurement.Width >= 24) {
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
	var base, selectedRec Evidence
	if selected >= 0 {
		e := records[selected]
		selectedRec = e
		base = bases[e.Example]
		// For a contrast finding with a synthetic partner, pair against the partner.
		for _, idx := range f.Evidence {
			cand := records[idx]
			if cand.Example == e.Example && !slices.Equal(cand.Assignment, e.Assignment) && len(cand.Assignment) < len(e.Assignment) && len(cand.Assignment) > len(base.Assignment) {
				base = cand
			}
		}
		card.Subject = component.VariantName(e)
		if e.Label != "" {
			card.Subject += " · " + e.Label
		}
		card.BaseCell = matrixCell{Number: slices.IndexFunc(records, func(row Evidence) bool {
			return row.Example == e.Example && row.Origin == "rendered" && len(row.Assignment) == 0
		}) + 1, ShotURL: shotURL(bases[e.Example]), Label: "Base"}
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
		card.Measurement = f.PairMeasurement(base, selectedRec)
	} else {
		card.Measurement = f.MeasurementLine(records)
	}
	card.Title = f.Title()
	switch f.Kind {
	case "contrast":
		card.Severity, card.Description = "High", ""
	case "no_visible_focus":
		card.Severity = "High"
		card.Description = "No change was visible around the control. Check for a scripted indicator or one outside the preview."
	case "no_match":
		if !strings.Contains(card.Description, "dead CSS") {
			card.Description = "None of the tested examples matched this rule. It may be dead CSS or an untested case. " + card.Description
		}
	case "forced_colours":
		card.Severity = "High"
	}
	return card
}

type findingHighlight struct {
	Finding
	Title, FamilyName, Measurement, Card, Evidence string
}

func highlight(c Component, f matrixFinding) findingHighlight {
	return findingHighlight{Finding: f.Finding, Title: f.Title, FamilyName: c.Name, Measurement: f.Measurement, Card: "?matrix=" + c.Family + "#finding-" + f.ID, Evidence: f.Primary.Href}
}
func topFindings(list []findingHighlight) []findingHighlight {
	slices.SortStableFunc(list, func(a, b findingHighlight) int { return strings.Compare(a.Severity, b.Severity) })
	return list[:min(3, len(list))]
}
