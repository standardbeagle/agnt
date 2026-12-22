package designlib

import (
	"encoding/json"
	"math"
	"net/url"
	"strings"
	"testing"
	"time"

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
		state.MatchedRules = []MatchedRule{{Selector: ".btn:focus", RuleKey: "sheet.2", Source: "sheet.2", SourceFile: "http://localhost/main.css", Line: 37, Declarations: []Declaration{{Property: "outline", Value: "none", Line: 38}}}}
		graph.Add(base)
		graph.Add(state)
		graph.Report(component.Family, graph.Evidence, Finding{Kind: "no_visible_focus", Message: "No focus", Contract: "Verified", Evidence: []int{2 * i, 2*i + 1}})
	}
	fs := graph.Findings[component.Family]
	require.Len(t, fs, 1)
	f := fs[0]
	require.NotEmpty(t, f.ID)
	require.Equal(t, "/main.css:38", f.Location())
	require.Equal(t, "outline: none", f.Declaration)
	require.Contains(t, f.Next, ":focus-visible")
	require.Equal(t, 4, f.Affected.Count)
	require.Len(t, f.Affected.Names, 3)
	require.True(t, f.Affected.Truncated)
	baseIDs, states, all := f.References(graph.Evidence)
	require.Len(t, baseIDs, 4)
	require.Len(t, states, 4)
	require.Len(t, all.Names, 4)
	for i, p := range f.Pairs(graph.Evidence) {
		require.Equal(t, EvidencePair{Example: all.Names[i], Base: baseIDs[i], State: states[i]}, p)
	}
	require.False(t, all.Truncated)
	view := buildMatrix(component, StatesSummary{}, graph, url.Values{})
	require.Contains(t, view.Findings[0].Subject, "Save")
	sum := &Summary{Components: []Component{component}, Pages: 1, Graph: graph}
	doc := string(DesignMD(sum, "demo"))
	require.Contains(t, doc, "8 records")
	require.Contains(t, doc, states[3])
	require.Contains(t, doc, `"pairs"`)
	require.Contains(t, doc, "## Appendix · Evidence")
	require.Contains(t, doc, "outline: none")
	require.Contains(t, doc, ":focus-visible")
	html, err := renderLibrary(sum, "demo", "nonce", view)
	require.NoError(t, err)
	require.Contains(t, string(html), "112.7 × 30.0")
	require.Contains(t, string(html), "main.css:37")
	require.Contains(t, string(html), `class="mx-issue" data-severity="High"`)
	require.Contains(t, string(html), "High finding: No visible focus")
	require.GreaterOrEqual(t, strings.Count(string(html), "no change detected around the control; a scripted or distant indicator is possible"), 4)
	require.Contains(t, doc, "**No visible keyboard focus** · "+code("Save (/)")+" · keyboard focus · Keyboard focus identical to base · Expected a visible change")
	require.Contains(t, doc, `design_library {action: "states", finding: "`+f.ID+`", detail: "full"}`)
	require.NotContains(t, string(html), "Finding · #")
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
				require.Contains(t, string(content), "Resolved since the previous crawl")
				require.Contains(t, string(content), `title="#`+graph.Evidence[3].StableID()+`"`)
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
	require.Equal(t, "3 planned · 0 isolated · 2 with interference · 1 not rendered", c.Breakdown())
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
		require.Equal(t, []axisCount{{"State", "hover", 2}}, view.Totals)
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
		state.MatchedRules = []MatchedRule{{RuleKey: "link", Source: "/app.css:1", Selector: ".btn--link", Declarations: []Declaration{{Property: "padding", Value: "0", Line: 27}}}}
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

func TestFinding_ForcedColoursAndDisabledRecheck(t *testing.T) {
	const forced, focused = "media.forced-colors=active", "self.keyboard-focus=on"
	env := Environment{ViewportW: 1280, Chrome: "Chrome/123", Media: map[string]string{"forced-colors": "active"}}
	base, focus := graphEvidence(), graphEvidence(focused)
	plain, both := graphEvidence(forced), graphEvidence(forced, focused)
	for _, e := range []*Evidence{&base, &focus, &plain, &both} {
		e.Intent = "probe"
		e.Measurement = &StateMeasurement{Width: 40, Height: 30, Enabled: true, TabReachable: true, DisabledStyle: strings.Repeat("a", 64)}
		e.Longhands["outline-style"], e.Longhands["outline-width"] = "none", "0px"
	}
	plain.Env, both.Env = env, env
	both.Longhands["outline-style"], both.Longhands["outline-width"] = "solid", "2px"
	g := NewStateGraph()
	g.Dimensions = map[string][]Dimension{base.Example.Family: {{ID: "media.forced-colors", Confidence: "high"}, {ID: "self.keyboard-focus", Confidence: "high"}, {ID: "self.pseudo.disabled", Confidence: "high"}}}
	g.Evidence = []Evidence{base, focus, plain, both}
	f := Finding{Kind: "forced_colours", Evidence: []int{0, 1, 2, 3}}
	require.Equal(t, []EvidencePair{{Example: both.Name(), Base: plain.StableID(), State: both.StableID()}}, f.Pairs(g.Evidence))
	require.False(t, g.passed(f, base, both), "an outline that painted nothing")
	both.Measurement.FocusPaintChanged = true
	require.True(t, g.passed(f, base, both))
	g.Evidence = []Evidence{base, focus, both}
	require.False(t, g.passed(f, base, both), "nothing to compare with in forced colors")
	plain.Longhands["outline-style"], plain.Longhands["outline-width"] = "solid", "2px"
	g.Evidence = []Evidence{base, focus, plain, both}
	require.False(t, g.passed(f, base, both), "the same outline without focus")

	f = Finding{Kind: "disabled_looks_enabled", Evidence: []int{0, 1}}
	disabled := graphEvidence("self.pseudo.disabled=on")
	disabled.Measurement = &StateMeasurement{Width: 40, Height: 30, DisabledStyle: base.Measurement.DisabledStyle}
	require.False(t, g.passed(f, base, disabled))
	disabled.Measurement.DisabledStyle = ""
	require.False(t, g.passed(f, base, disabled), "no measurement")
	disabled.Measurement.DisabledStyle = strings.Repeat("b", 64)
	require.True(t, g.passed(f, base, disabled))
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
	for _, s := range []string{"### Review", finding.ID, "#" + hover.StableID(), "oldfocus", "resolved since last crawl", "1 of 1 resolved"} {
		require.Contains(t, doc, s)
	}
}

func TestStates_MatrixVerdictAndLegend(t *testing.T) {
	g := NewStateGraph()
	e := graphEvidence()
	e.Measurement = &StateMeasurement{Width: 80, Height: 32}
	id := e.Example.Family
	g.Add(e)
	g.Skipped[id].StateCoverage = &StateCoverage{Raw: "12", NotPlanned: "8", Infeasible: "3", Examples: 1}
	g.Report(id, g.Evidence, Finding{Kind: "no_visible_focus", Message: "No ring", Contract: "Test", Evidence: []int{0}})
	component := Component{Family: id, Name: "Button", Variants: []Variant{{FP: e.Example.BaseFP, Name: "btn--ghost · btn--sm"}}}
	html, err := renderLibrary(&Summary{Pages: 1, Graph: g, Components: []Component{component}}, "demo", "nonce", buildMatrix(component, StatesSummary{}, g, nil))
	require.NoError(t, err)
	doc := string(html)
	for _, s := range []string{"1 of 1 variant · 1 of 1 core check", "1 high · 0 review", `<details class="mx-accounting"><summary>How we counted</summary>`, "9 modelled states", "1 reached measurement · budget 128 per component", "Variant × state", CoverageGloss, "id=\"findings\"", "Node detail"} {
		_, rest, ok := strings.Cut(doc, s)
		require.True(t, ok, s)
		doc = rest
	}
	require.Contains(t, string(html), `class="mx-variant">btn--ghost · btn--sm`)
}

func TestStates_DiffIgnoresInactiveLines(t *testing.T) {
	a, b := graphEvidence(), graphEvidence("self.keyboard-focus=on")
	for _, prefix := range []string{"outline", "border-left", "border-inline-start", "text-decoration"} {
		style := prefix + "-style"
		if prefix == "text-decoration" {
			style = prefix + "-line"
		}
		a.Longhands[style] = "none"
		b.Longhands[style] = "none"
		for _, key := range []string{prefix + "-color", prefix + "-width"} {
			a.Longhands[key] = "3px"
			b.Longhands[key] = "2px"
		}
	}
	require.Empty(t, Diff(a, b))
	b.Longhands["outline-style"] = "solid"
	require.Equal(t, Change{"—", "2px"}, Diff(a, b)["outline-width"])
	require.Equal(t, "3px", a.Longhands["outline-width"])
	require.Equal(t, "/css/kiln.css", SourcePath("https://localhost:5281/css/kiln.css?v=1#x"))
}

func TestDesignTokenCountsAndWarnings(t *testing.T) {
	s := &Summary{Pages: 1, Colors: []Token{{Uses: 1}, {Uses: 1, Outlier: true}, {Uses: 3}}}
	require.Equal(t, TokenCounts{Observed: 3, Exported: 1, Once: 1, Outliers: 1}, s.ColorTokens())
	require.Equal(t, 1, tokenCounts([]Token{{Uses: 2}, {Uses: 3}}, 1).Capped)
	b, e := graphEvidence(), graphEvidence("self.pseudo.hover=on")
	e.Measurement = &StateMeasurement{Width: 90, Height: 30}
	e.Measurement.SetContrast("#b8c2d0", "#ffffff", 14, 600)
	g := NewStateGraph()
	g.Add(b)
	g.Add(e)
	id := b.Example.Family
	g.Report(id, g.Evidence, Finding{Kind: "contrast", Message: "contrast", Contract: "test", Evidence: []int{0, 1}})
	g.Report(id, g.Evidence, Finding{Kind: "no_match", Message: "context", Contract: "test", Evidence: []int{1}})
	s.Graph = g
	c := Component{Family: id, Kind: "button", Variants: []Variant{{FP: e.Example.BaseFP, Label: "Export", Contrast: 15.52, Example: Example{Sel: "button:nth-of-type(1)"}}}}
	s.Components = []Component{c}
	html, err := RenderView(s, "Demo", "nonce")
	require.NoError(t, err)
	for _, want := range []string{"Base text 15.52:1", "hover fails 1.80:1", "<summary>Export</summary>", s.ColorTokens().String()} {
		require.Contains(t, string(html), want)
	}
	require.Contains(t, string(DesignMD(s, "Demo")), s.ColorTokens().String())
	g.Findings[id] = g.Findings[id][1:]
	html, err = renderLibrary(s, "Demo", "nonce", buildMatrix(c, StatesSummary{}, g, nil))
	require.NoError(t, err)
	for _, want := range []string{`data-severity="Review"`, "Review finding: Rule not tested in its context", "Skip to evidence", "mx-mobile-heading", "@media(forced-colors:active)"} {
		require.Contains(t, string(html), want)
	}
}

func TestStates_RecheckRequiresPositiveEvidence(t *testing.T) {
	dir := t.TempDir()
	store, err := Open(dir)
	require.NoError(t, err)
	old := NewStateGraph()
	b, h := graphEvidence(), graphEvidence("self.pseudo.hover=on")
	id := b.Example.Family
	old.Add(b)
	old.Add(h)
	old.Report(id, old.Evidence, Finding{Kind: "no_match", Rule: ".card .btn:hover", Message: "no ancestor", Contract: "test", Evidence: []int{1}})
	require.NoError(t, store.SetStateGraph(old))
	finding := old.Findings[id][0].ID
	fresh := NewStateGraph()
	fresh.Add(b)
	h.Render = "impure: page mutated"
	fresh.Add(h)
	require.NoError(t, store.ApplyRecheck(old, fresh, finding, 1))
	result := store.StateGraph()
	require.Equal(t, "not rechecked", result.Recheck.Status)
	require.Equal(t, []UnverifiedFinding{{Finding: finding, Family: id, Status: OpenNotRechecked, Reason: "impure: page mutated"}}, result.Recheck.NotRechecked)
	require.Equal(t, "unavailable", result.Recheck.Results[0].Measurements[0].Current)
	summary := &Summary{Pages: 1, Graph: result}
	html, err := RenderView(summary, "Demo", "nonce")
	require.NoError(t, err)
	for _, output := range [][]byte{html, DesignMD(summary, "Demo")} {
		require.Contains(t, string(output), "Other checks are from previous runs.")
	}
	require.Equal(t, "not rechecked", result.Findings[id][0].Status)
	require.Empty(t, result.Reviews)
	require.Equal(t, old.ID, result.PreviousID)
	require.Equal(t, "pure", result.Evidence[1].Render)
	require.Empty(t, old.Findings[id][0].Status)
	require.Nil(t, old.Recheck)
	require.ErrorContains(t, store.ApplyRecheck(old, fresh, finding, 1), "changed")
	require.NoError(t, store.Save())
	reloaded, err := Open(dir)
	require.NoError(t, err)
	require.Equal(t, result.ID, reloaded.StateGraph().ID)
	bad := *result
	bad.Recheck = &Recheck{Finding: finding, Status: "resolved", Pure: 4, Planned: 1, Routes: 1}
	require.Error(t, bad.validate(nil))
}

// A page that never opened has no Chrome version. That is a failed render,
// not a changed environment: the other finding's result must survive it.
func TestStates_RecheckKeepsResultsWhenOneRenderFails(t *testing.T) {
	for name, failBase := range map[string]bool{"state": false, "base and state": true} {
		t.Run(name, func(t *testing.T) {
			store, err := Open(t.TempDir())
			require.NoError(t, err)
			old, fresh := NewStateGraph(), NewStateGraph()
			for i, sel := range []string{"#save", "#share"} {
				b, h := graphEvidence(), graphEvidence("self.pseudo.hover=on")
				b.Example.Selector, h.Example.Selector = sel, sel
				old.Add(b)
				old.Add(h)
				old.Report(b.Example.Family, old.Evidence, Finding{Kind: "no_match", Rule: sel + ":hover", Message: sel, Contract: "test", Evidence: []int{2*i + 1}})
				if i == 1 {
					fail := func(e *Evidence, why string) {
						*e = Evidence{Label: e.Label, Intent: e.Intent, Assignment: e.Assignment, Key: e.Key, Example: e.Example, Origin: e.Origin, Reachable: e.Reachable, Env: Environment{ViewportW: e.Env.ViewportW}, Render: "not_rendered: " + why}
					}
					if failBase {
						fail(&b, "preparation timeout")
						fail(&h, "baseline unavailable")
					} else {
						fail(&h, "preparation timeout")
					}
				}
				fresh.Add(b)
				fresh.Add(h)
				if i == 0 {
					fresh.Report(b.Example.Family, fresh.Evidence, Finding{Kind: "no_match", Rule: sel + ":hover", Message: sel, Contract: "test", Evidence: []int{1}})
				}
			}
			family := old.Evidence[0].Example.Family
			require.NoError(t, store.SetStateGraph(old))
			ids := map[string]string{}
			for _, f := range old.Findings[family] {
				ids[f.Rule] = f.ID
			}
			require.Len(t, ids, 2)
			require.NotEqual(t, old.Evidence[3].StableID(), fresh.Evidence[3].StableID(), "premise: a failed render lost its environment")
			require.NoError(t, store.ApplyRecheck(old, fresh, ids["#save:hover"], 1, ids["#share:hover"]))
			got := store.StateGraph()
			require.Equal(t, "mixed", got.Recheck.Status)
			status := map[string]string{}
			for _, r := range got.Recheck.Results {
				status[r.Finding] = r.Status
			}
			require.Equal(t, map[string]string{ids["#save:hover"]: "persistent", ids["#share:hover"]: "not rechecked"}, status)
			why := "not_rendered: preparation timeout"
			if failBase {
				why = "not_rendered: baseline unavailable"
			}
			require.Equal(t, []UnverifiedFinding{{Finding: ids["#share:hover"], Family: family, Status: OpenNotRechecked, Reason: why}}, got.Recheck.NotRechecked)
			require.Equal(t, old.Evidence[2:], got.Evidence[2:], "the earlier rows stand")
		})
	}
}

func TestStates_OmissionsBounded(t *testing.T) {
	c := StateCounts{StateCoverage: &StateCoverage{Examples: 2, Raw: "4", NotPlanned: "4", Infeasible: "0", SyntheticOmitted: "2", SinglesOmitted: 1, OmittedByState: map[string]int{"hover": 1}}}
	require.NoError(t, c.CheckIdentities())
	c.OmittedByState["hover"] = 2
	require.Error(t, c.CheckIdentities())
	c.OmittedByState["hover"] = 1
	c.SyntheticOmitted = "4"
	require.Error(t, c.CheckIdentities())
	c.SyntheticOmitted = "5"
	require.Error(t, c.CheckIdentities())
}

func TestStates_RecheckMultipleMeasurementsForOneID(t *testing.T) {
	store, err := Open(t.TempDir())
	require.NoError(t, err)
	graph := func() *StateGraph {
		g := NewStateGraph()
		for i, sel := range []string{"#save", "#share"} {
			b, h := graphEvidence(), graphEvidence("self.pseudo.hover=on")
			b.Example.Selector, h.Example.Selector = sel, sel
			g.Add(b)
			g.Add(h)
			g.Report(b.Example.Family, g.Evidence, Finding{Kind: "no_match", Rule: ".card .btn:hover", Message: sel, Contract: "test", Evidence: []int{2*i + 1}})
		}
		return g
	}
	old := graph()
	family := old.Evidence[0].Example.Family
	require.NoError(t, store.SetStateGraph(old))
	id := old.Findings[family][0].ID
	require.Equal(t, id, old.Findings[family][1].ID)
	require.NoError(t, store.ApplyRecheck(old, graph(), id, 1))
	got := store.StateGraph()
	require.Equal(t, "persistent", got.Recheck.Status)
	require.Len(t, got.Findings[family], 2)
	require.Equal(t, []int{3}, got.Findings[family][1].Evidence)
}

func TestDesignMD_ObservedScaleAndSnapshot(t *testing.T) {
	start := time.Date(2026, 12, 1, 12, 34, 56, 0, time.UTC)
	s := &Summary{Graph: NewStateGraph(), Crawl: &Crawl{StartedAt: start, EndedAt: start.Add(time.Minute)}, Components: []Component{
		{Name: "nav__link", Kind: "link", Uses: 3}, {Name: "field__input", Kind: "input", Uses: 1}, {Name: "toggle", Uses: 1},
	}, Radii: []Token{{Name: "radius", Value: "10px", Uses: 5}}}
	for _, val := range []string{"1px", "3px", "9px", "14px"} {
		s.Spacing = append(s.Spacing, Token{Name: "space-" + val, Value: val, Uses: 3})
	}
	doc := string(DesignMD(s, "Kiln"))
	for _, want := range []string{s.Graph.ID, "2026-12-01T12:34:56Z", "took 1m0s", "Observed spacing", "Observed corner radii", "`nav__link`", "`field__input`", "`toggle`", "omitted from YAML (observed once)"} {
		require.Contains(t, doc, want)
	}
	require.NotContains(t, doc, "\nspacing:\n")
	require.NotContains(t, doc, "\nrounded:\n")
	require.Zero(t, s.SpacingTokens().Exported)
	for _, val := range []string{"4px", "8px", "12px"} {
		s.Spacing = append(s.Spacing, Token{Name: "space-" + val, Value: val, Uses: 50})
	}
	doc = string(DesignMD(s, "Kiln"))
	require.Contains(t, doc, "Suggested 4px scale")
	require.NotContains(t, doc, "space-9px")
	require.Equal(t, 3, s.SpacingTokens().Exported)
}

func TestDesignMD_PillRadiiAndExampleSelectors(t *testing.T) {
	s := &Summary{Radii: []Token{{Value: "4px", Uses: 3}, {Value: "8px", Uses: 3}, {Value: "12px", Uses: 3}, {Value: "999px", Uses: 100}, {Value: "1000px", Uses: 100}, {Value: "50%", Uses: 100}}}
	doc := string(DesignMD(s, "Demo"))
	require.Contains(t, doc, "The radius scale has 3 steps")
	require.Contains(t, doc, "`999px` (100×)")
	require.Contains(t, doc, "`50%` (100×)")
	require.NotContains(t, doc, "Off-grid")
	v := Variant{Classes: []string{"btn"}, Example: Example{Sel: "html > body > button:nth-of-type(1)"}}
	require.Equal(t, ".btn", exampleSelector(v))
	v.Example.Sel = "html > body > button#save"
	require.Equal(t, "#save", exampleSelector(v))
}

func TestStates_DesignMDScaleReasonsNamesAndGuidance(t *testing.T) {
	g := NewStateGraph()
	g.Add(graphEvidence())
	g.Add(graphEvidence("self.keyboard-focus=on"))
	id := g.Evidence[0].Example.Family
	g.Report(id, g.Evidence, Finding{Kind: "no_visible_focus", Rule: ".btn--link:focus", Message: "no change", Contract: "focus", Evidence: []int{0, 1}})
	g.Skipped[id].StateCoverage = &StateCoverage{NotPlanned: "1004", SyntheticOmitted: "1000", SinglesOmitted: 1}
	s := &Summary{Graph: g, Pages: 1, Components: []Component{{Name: "button", Family: id, Uses: 2, Pages: 1, Variants: []Variant{{Name: "btn--link", Uses: 2}}}}, Spacing: []Token{{Value: "8px", Uses: 2}}, Radii: []Token{{Value: "5px", Uses: 2}}}
	doc := string(DesignMD(s, "Demo"))
	for _, want := range []string{`"btn--link":`, "`btn--link`", "Off-grid means outside the 4px grid. A value can still belong to the design system.", "No spacing scale suggested. Fewer than three", "No radius scale suggested. 0.0% of uses above 2px align to 4px, below the 85%", "1 core check omitted · 1,000 untested synthetic combinations · 3 other unplanned checks (bases or single states) | 1,006 modelled states | 1 |", "1 visual variant on 1 page."} {
		require.Contains(t, doc, want)
	}
	require.NotContains(t, doc, "1 pages")
	_, guide, _ := strings.Cut(doc, "## Do's and Don'ts")
	require.Contains(t, guide, "[States](#states)")
	require.NotContains(t, guide, ":focus-visible")
	require.Equal(t, 1, strings.Count(doc, ":focus-visible"))
}

func TestStates_RecheckMeasurementHistory(t *testing.T) {
	store, err := Open(t.TempDir())
	require.NoError(t, err)
	makeGraph := func(color string) *StateGraph {
		g := NewStateGraph()
		for _, e := range []Evidence{graphEvidence(), graphEvidence("self.pseudo.hover=on")} {
			fg := "#000000"
			if len(e.Assignment) > 0 {
				fg = color
				e.Intent = "probe"
			}
			e.Measurement = &StateMeasurement{Width: 80, Height: 32}
			e.Measurement.SetContrast(fg, "#ffffff", 14, 600)
			g.Add(e)
		}
		return g
	}
	old := makeGraph("#b8c2d0")
	family := old.Evidence[0].Example.Family
	old.Report(family, old.Evidence, Finding{Kind: "contrast", Message: "low", Contract: "contrast", Evidence: []int{0, 1}})
	old.Report(family, old.Evidence, Finding{Kind: "no_match", Rule: ".card button:hover", Message: "context", Contract: "context", Evidence: []int{1}})
	require.NoError(t, store.SetStateGraph(old))
	require.NoError(t, store.ApplyRecheck(old, makeGraph("#3730a3"), old.Findings[family][0].ID, 1))
	g := store.StateGraph()
	require.Len(t, g.Recheck.NotRechecked, 1)
	require.Equal(t, "outside this request", g.Recheck.NotRechecked[0].Reason)
	r := g.Recheck.Results[0]
	require.Equal(t, "resolved", r.Status)
	require.Equal(t, 1, r.Passed)
	require.Equal(t, []MeasurementChange{{old.Evidence[1].StableID(), "1.80:1", "9.93:1", true}}, r.Measurements)
	require.Equal(t, r.Measurements, g.Reviews[family][0].Measurements)
}

func TestStates_SyntheticOmissionsByCategory(t *testing.T) {
	// Two exclusive classes give three variant choices, plus one state
	// and one media axis. The three planned checks include one mixed pair.
	g := NewStateGraph()
	b := graphEvidence()
	id := b.Example.Family
	c := Component{Family: id, Name: "button", Variants: []Variant{{FP: b.Example.BaseFP, Name: "btn"}}}
	for _, e := range []Evidence{b, graphEvidence("self.class.btn--sm=on"), graphEvidence("self.attr.aria-invalid==true", "media.forced-colors=active")} {
		g.Add(e)
	}
	g.Dimensions = map[string][]Dimension{id: {
		{ID: "self.class.btn--sm", Values: []string{"base", "on"}},
		{ID: "self.class.btn--lg", Values: []string{"base", "on"}},
		{ID: "media.forced-colors", Values: []string{"base", "active"}},
		{ID: "self.attr.aria-invalid", Values: []string{"base", "=true"}},
	}}
	g.Skipped[id].StateCoverage = &StateCoverage{Examples: 1, Raw: "16", Infeasible: "4", NotPlanned: "9", SyntheticOmitted: "7"}
	p := g.PlanOverview(c)
	require.Equal(t, map[string]string{"variant only": "1", "variant + state": "2", "variant + media": "2", "variant + state + media": "2"}, p.SyntheticByCategory)
	require.Equal(t, map[string]int{"self.class.btn--sm=on": 1, "self.class.btn--lg=on": 1}, p.ForcedPairs)
	for _, matrix := range []*matrixView{nil, buildMatrix(c, StatesSummary{}, g, nil)} {
		html, err := renderLibrary(&Summary{Pages: 1, Graph: g, Components: []Component{c}}, "Example", "nonce", matrix)
		require.NoError(t, err)
		require.Contains(t, string(html), `<details class="mx-accounting"><summary>2 of 11 other combinations sampled — why?</summary>`)
		require.Contains(t, string(html), "7 untested synthetic combinations")
		require.Contains(t, string(html), "2 variant &#43; media")
		require.NotContains(t, string(html), "3 of 12")
	}
	g.Evidence = g.Evidence[:2]
	require.Nil(t, g.PlanOverview(c).SyntheticByCategory)
}

func TestStates_ExportFamilyAndAppendix(t *testing.T) {
	g := NewStateGraph()
	base, hover := graphEvidence(), graphEvidence("self.pseudo.hover=on")
	g.Add(base)
	g.Add(hover)
	id := base.Example.Family
	g.Report(id, g.Evidence, Finding{Kind: "no_match", Message: "Missing context", Rule: ".card .btn:hover", Contract: "context", Evidence: []int{1}})
	c := Component{Family: id, Kind: "button", Name: "button", Uses: 14, Pages: 2, Variants: []Variant{{FP: base.Example.BaseFP, Name: "btn", Uses: 13}, {Name: "btn--lg", Uses: 1}}}
	doc := string(DesignMD(&Summary{Components: []Component{c}, Pages: 2, Graph: g}, "Example"))
	guide, appendix, ok := strings.Cut(doc, "## Appendix")
	require.True(t, ok)
	require.Contains(t, guide, "family used 14×")
	require.Contains(t, guide, "Single-use variants omitted from YAML · `btn--lg`")
	require.NotContains(t, guide, "`button` · observed once")
	for _, value := range []string{hover.StableID(), "```json"} {
		require.NotContains(t, guide, value)
		require.Contains(t, appendix, value)
	}
}
