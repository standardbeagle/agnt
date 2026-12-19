package designlib

import (
	"encoding/json"
	"math"
	"net/url"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestFinding_SourceAndResolution(t *testing.T) {
	graph := NewStateGraph()
	component := Component{Name: "Button", Family: "01234567"}
	for i, label := range []string{"Link", "Save", "Export", "Close"} {
		base, state := graphEvidence(), graphEvidence("self.keyboard-focus=on")
		fp := []string{"abcdef12", "abcdef13", "abcdef14", "abcdef15"}[i]
		uses := 1
		if label == "Save" {
			uses = 30
		}
		component.Variants = append(component.Variants, Variant{FP: fp, Name: label, Uses: uses})
		for _, e := range []*Evidence{&base, &state} {
			e.Intent = "probe"
			e.Example.BaseFP = fp
			e.Example.Selector = "#" + label
			e.Label = label
			e.Longhands["outline-style"] = "none"
			e.Measurement = &StateMeasurement{Enabled: true, TabReachable: true, Width: 112.65625, Height: 30}
		}
		state.Witness = nil
		state.MatchedRules = []MatchedRule{{Selector: ".btn:focus", RuleKey: "sheet.2", Source: "sheet.2", SourceFile: "http://localhost/main.css", Line: 37, Declarations: []Declaration{{"outline", "none", 38}}}}
		graph.Add(base)
		graph.Add(state)
		graph.Report(component.Family, graph.Evidence, Finding{Kind: "no_visible_focus", Message: "No focus", Contract: "Verified", Evidence: []int{2 * i, 2*i + 1}})
	}
	fs := graph.Findings[component.Family]
	require.Len(t, fs, 1)
	f := fs[0]
	require.NotEmpty(t, f.ID)
	require.Equal(t, "main.css:38", f.Location())
	require.Equal(t, "outline: none", f.Declaration)
	require.Contains(t, f.Next, ":focus-visible")
	require.Equal(t, 4, f.Affected.Count)
	require.Len(t, f.Affected.Names, 3)
	view := buildMatrix(component, StatesSummary{}, graph, url.Values{})
	require.Contains(t, view.Findings[0].Subject, "Save")
	sum := &Summary{Components: []Component{component}, Pages: 1, Graph: graph}
	doc := string(DesignMD(sum, "demo"))
	require.Contains(t, doc, "outline: none")
	require.Contains(t, doc, ":focus-visible")
	html, err := renderLibrary(sum, "demo", "nonce", view)
	require.NoError(t, err)
	require.Contains(t, string(html), "112.7 × 30.0")
	require.Contains(t, string(html), "main.css:37")
	require.Contains(t, string(html), `class="mx-issue"`)
	require.Contains(t, string(html), `?matrix=01234567#`+graph.Evidence[3].StableID())
	for _, mode := range []string{"fixed", "lost", "different label", "different viewport", "impure", "no delta", "invisible outline", "different assignment"} {
		t.Run(mode, func(t *testing.T) {
			current := NewStateGraph()
			for i, e := range graph.Evidence {
				if i == 1 {
					switch mode {
					case "lost":
						continue
					case "different label":
						e.Label = "Changed"
					case "different viewport":
						e.Env.ViewportW = 375
					case "impure":
						e.Render = "impure: page mutated"
					case "different assignment":
						e.Assignment = NewAssignment("self.pseudo.hover=on")
						e.Key = e.Assignment.LogicalKey()
					}
				}
				if i%2 == 1 && !(mode == "no delta" && i == 1) {
					m := *e.Measurement
					m.FocusPaintChanged = mode != "invisible outline" || i != 1
					e.Measurement = &m
					e.Longhands = map[string]string{"outline-style": "solid", "outline-width": "2px"}
				}
				current.Add(e)
			}
			current.comparePrevious(graph)
			r := current.Reviews[component.Family][0]
			require.Equal(t, mode == "fixed", r.Status == "resolved")
			require.Equal(t, 4, r.Previous)
			require.Equal(t, f.ID, r.ID)
			if mode == "fixed" {
				require.Equal(t, 4, r.Rechecked)
				sum.Graph = current
				content, err := renderLibrary(sum, "demo", "nonce", buildMatrix(component, StatesSummary{}, current, url.Values{}))
				require.NoError(t, err)
				require.Contains(t, string(content), "Resolved since last crawl")
				require.Contains(t, string(content), "#"+graph.Evidence[3].StableID()+" · Save (/)")
			} else {
				require.Equal(t, 3, r.Rechecked)
			}
		})
	}
}

func TestStates_CoverageEvidenceAndReasons(t *testing.T) {
	g := NewStateGraph()
	for _, status := range []string{"not_rendered: needs ancestor .card", "impure: page mutated", "impure: container resize"} {
		e := graphEvidence()
		e.Render = status
		if status == "impure: container resize" {
			e.Longhands = nil
		}
		g.Add(e)
	}
	e := graphEvidence()
	e.Origin = "captured"
	e.Render = "not_rendered: captured"
	e.Reachable = "captured"
	e.Longhands = nil
	e.CapturedStyle = &Style{}
	g.Add(e)
	c := g.Total()
	require.Equal(t, "3 planned · 0 pure · 2 impure · 1 not rendered", c.Breakdown())
	require.Equal(t, "4 evidence records = 3 planned attempts + 1 captured observation", c.Records())
	require.Equal(t, "1 evidence record = 1 planned attempt + 0 captured observations", Coverage{Evidence: 1}.Records())
	sum := &Summary{Pages: 1, Graph: g, Components: []Component{{Name: "Card", Family: e.Example.Family}}}
	overview, err := RenderView(sum, "demo", "nonce")
	require.NoError(t, err)
	for _, text := range []string{string(overview), string(DesignMD(sum, "demo"))} {
		require.Contains(t, text, c.Breakdown())
		require.Contains(t, text, "needs ancestor .card")
		require.Contains(t, text, CoverageGloss)
	}
	data, err := StatesJSON(map[string]any{"evidence": 1, "findings": []string{"first"}, "summary": c})
	require.NoError(t, err)
	require.True(t, json.Valid(data))
	require.True(t, strings.HasPrefix(string(data), `{"summary":`))
	require.Less(t, strings.Index(string(data), `"findings":[`), strings.Index(string(data), `"evidence":`))
}

func TestFinding_SpacingAndDiff(t *testing.T) {
	for _, tc := range []struct {
		minor, major int
		flag         bool
	}{{2, 11, false}, {3, 17, false}, {1, 5, false}, {2, 30, true}, {1, 30, true}} {
		d := tokenDistance("spacing", Token{Value: "10px", Uses: tc.minor}, Token{Value: "9px", Uses: tc.major})
		require.Equal(t, tc.flag, !math.IsInf(d, 1))
	}
	a, b := graphEvidence(), graphEvidence("self.pseudo.hover=on")
	a.Longhands["opacity"] = "1"
	b.Longhands["opacity"] = ".5"
	require.Equal(t, map[string]Change{"opacity": {"1", ".5"}}, Diff(a, b))
	b.Render = "not_rendered: invisible"
	require.Nil(t, Diff(a, b))
}

func TestFinding_ConsistentStateSpacing(t *testing.T) {
	g := NewStateGraph()
	g.Dimensions = map[string][]Dimension{"01234567": {{ID: "self.pseudo.hover", Confidence: "high"}}}
	for _, name := range []string{"#first", "#second"} {
		e := graphEvidence("self.pseudo.hover=on")
		e.Measurement = &StateMeasurement{Width: 90, Height: 32}
		e.Example.Selector = name
		e.Longhands["padding-left"] = "10px"
		e.Longhands["padding-right"] = "10px"
		g.Add(e)
	}
	s := Summary{Spacing: []Token{{Value: "9px", Uses: 11}}}
	s.StateOutliers(g)
	require.Empty(t, g.Findings)
	s.Spacing[0].Uses = 30
	s.StateOutliers(g)
	require.NotEmpty(t, g.Findings)
}

func TestStates_GraphSelectsFailingExample(t *testing.T) {
	g := NewStateGraph()
	id := "01234567"
	g.Dimensions = map[string][]Dimension{id: {{ID: "self.pseudo.hover", Values: []string{"base", "on"}, Confidence: "high"}}}
	c := Component{Family: id, Name: "Button"}
	for _, label := range []string{"Save", "Export"} {
		for _, e := range []Evidence{graphEvidence(), graphEvidence("self.pseudo.hover=on")} {
			e.Example.Selector = "#" + label
			e.Label = label
			if len(e.Assignment) > 0 {
				e.Longhands["color"] = "blue"
			}
			g.Add(e)
		}
	}
	g.Report(id, g.Evidence, Finding{Kind: "rule_no_effect", Rule: ".btn:hover", Message: "Example", Contract: "Verified", Evidence: []int{2, 3}})
	for _, tc := range []struct{ example, label string }{{"", "Export"}, {g.Evidence[0].StableID(), "Save"}} {
		view := buildMatrix(c, StatesSummary{}, g, url.Values{"example": {tc.example}})
		require.Contains(t, view.Selected, tc.label)
		require.Len(t, view.Transitions, 1)
		require.Contains(t, view.Transitions[0].Diff, "color   red → blue")
		require.Equal(t, []string{"hover 2"}, view.Totals)
	}
}

func TestFinding_SeverityAndTargetMeasurement(t *testing.T) {
	graph := NewStateGraph()
	const family = "01234567"
	for n, height := range []float64{22, 19} {
		base, state := graphEvidence(), graphEvidence("self.class.btn--link=on")
		for _, e := range []*Evidence{&base, &state} {
			e.Example.Selector = []string{"#first", "#second"}[n]
			e.Longhands["padding-top"] = "9px"
			e.Measurement = &StateMeasurement{Width: 50, Height: 40}
		}
		state.Longhands["padding-top"] = "0px"
		state.Measurement.Height = height
		state.MatchedRules = []MatchedRule{{Selector: ".btn--link", Declarations: []Declaration{{"padding", "0", 27}}}}
		state.Witness = &state.MatchedRules[0]
		require.True(t, state.FitsStorage())
		graph.Add(base)
		graph.Add(state)
		graph.Report(family, graph.Evidence, Finding{Kind: "target_size", Message: state.Example.Selector, Contract: "Measured", Evidence: []int{2 * n, 2*n + 1}})
	}
	graph.Report(family, graph.Evidence, Finding{Kind: "contrast", Message: "Contrast", Contract: "Measured", Evidence: []int{0, 1}})
	fs := graph.Findings[family]
	require.Len(t, fs, 2)
	require.Equal(t, "high", fs[0].Severity)
	require.Equal(t, "50.0 × 19.0 CSS px", fs[1].Measured)
	require.Equal(t, "padding: 0", fs[1].Declaration)
	require.Equal(t, 2, fs[1].Affected.Count)
	require.ElementsMatch(t, []int{0, 1, 2, 3}, fs[1].Evidence)
}

func TestFinding_MissingAncestorRecheck(t *testing.T) {
	g := NewStateGraph()
	e := graphEvidence("self.pseudo.hover=on")
	e.Measurement = &StateMeasurement{Width: 40, Height: 30}
	f := Finding{Kind: "no_match", Rule: ".card .btn:hover"}
	g.Dimensions = map[string][]Dimension{e.Example.Family: {{ID: "self.pseudo.hover", Confidence: "high"}}}
	require.False(t, g.passed(f, Evidence{}, e))
	e.MatchedRules = []MatchedRule{{Selector: f.Rule, At: []string{"@media print"}}}
	require.False(t, g.passed(f, Evidence{}, e))
	e.MatchedRules[0].At = nil
	require.True(t, g.passed(f, Evidence{}, e))
}

func TestStates_EvidenceAddressesAndDiff(t *testing.T) {
	a, b := graphEvidence(), graphEvidence("self.pseudo.hover=on")
	id := b.StableID()
	b.Example.BaseFP = "87654321"
	require.Equal(t, id, b.StableID())
	require.NotEqual(t, a.StableID(), id)
	b.Env.Media = map[string]string{"forced-colors": "active"}
	require.NotEqual(t, id, b.StableID())
	for _, side := range []string{"top", "bottom", "left", "right", "block-start", "block-end", "inline-start", "inline-end"} {
		key := "border-" + side + "-color"
		a.Longhands[key] = "red"
		b.Longhands[key] = "blue"
	}
	b.Longhands["color"] = "blue"
	require.Equal(t, []string{"color   red → blue", "border-color   red → blue"}, styleChanges(a, b))
	require.Len(t, Diff(a, b), 9)
	b.Longhands["border-right-color"] = "black"
	require.NotContains(t, CompactDiff(a, b), "border-color")
}

func TestFinding_NewlyCheckedAndVerificationExport(t *testing.T) {
	old := NewStateGraph()
	current := NewStateGraph()
	base, hover := graphEvidence(), graphEvidence("self.pseudo.hover=on")
	id := base.Example.Family
	old.Add(base)
	current.Add(base)
	current.Add(hover)
	current.Report(id, current.Evidence, Finding{Kind: "rule_no_effect", Rule: ".btn:hover", Message: "No change", Contract: "Measured", Evidence: []int{0, 1}})
	current.comparePrevious(old)
	finding := current.Findings[id][0]
	require.Equal(t, "newly_checked", finding.Status)
	current.Reviews[id] = []Review{{Kind: "no_visible_focus", ID: "oldfocus", Status: "resolved", Previous: 1, Rechecked: 1, Evidence: []int{1}}}
	doc := string(DesignMD(&Summary{Graph: current, Pages: 1, Components: []Component{{Name: "Button", Family: id}}}, "Example"))
	for _, s := range []string{"### Review", finding.ID, "#" + hover.StableID(), "oldfocus", "resolved since last crawl", "1 of 1 passed"} {
		require.Contains(t, doc, s)
	}
}

func TestStates_MatrixVerdictAndLegend(t *testing.T) {
	g := NewStateGraph()
	e := graphEvidence()
	id := e.Example.Family
	g.Add(e)
	g.Skipped[id].StateCoverage = &StateCoverage{Raw: "12", NotPlanned: "8", Infeasible: "3", Examples: 1}
	g.Report(id, g.Evidence, Finding{Kind: "no_visible_focus", Message: "No ring", Contract: "Test", Evidence: []int{0}})
	component := Component{Family: id, Name: "Button", Variants: []Variant{{FP: e.Example.BaseFP, Name: "btn--ghost · btn--sm"}}}
	html, err := renderLibrary(&Summary{Pages: 1, Graph: g, Components: []Component{component}}, "demo", "nonce", buildMatrix(component, StatesSummary{}, g, nil))
	require.NoError(t, err)
	doc := string(html)
	for _, s := range []string{"1 high · 0 review", "1 check,", "1 of 9 possible states checked (budget 64 per component)", "Variant × state", "id=\"findings\"", "How we counted", CoverageGloss, "Node detail"} {
		_, rest, ok := strings.Cut(doc, s)
		require.True(t, ok, s)
		doc = rest
	}
	require.Contains(t, string(html), `class="mx-variant">btn--ghost · btn--sm`)
}
