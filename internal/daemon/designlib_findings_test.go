package daemon

import (
	"strings"
	"testing"

	"github.com/chromedp/cdproto/css"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/stretchr/testify/require"
)

func TestFinding_NotInModelNeedsExhaustive(t *testing.T) {
	const id = "self.class.is-pending"
	part := designlib.StateAssignment{ID: id, Value: "on"}
	input := plannerInput(flagDimension("is-pending"))
	input.states.Families[0].Variants[0].Witnesses = []designlib.StateWitness{{Selector: ".btn.is-pending", Confidence: "high", All: []designlib.StateAssignment{part}}}
	b := &stateBinding{exhaustive: map[string]bool{id: true}, tuples: [][]designlib.StateAssignment{{{ID: id, Value: "off"}}}}
	for _, mode := range []string{"excluded", "included", "partial", "no binding", "captured"} {
		t.Run(mode, func(t *testing.T) {
			binding := *b
			bindings := map[string]*stateBinding{testFamily: &binding}
			switch mode {
			case "included":
				binding.tuples = [][]designlib.StateAssignment{{part}}
			case "partial":
				binding.exhaustive = nil
			case "no binding":
				bindings = nil
			}
			plan := planStates(input, bindings)
			f := plan.families[0]
			f.coverage.Checks = &designlib.StateChecks{}
			if mode == "captured" {
				f.captures = []designlib.Evidence{{Assignment: designlib.NewAssignment(designlib.StatePair(id, "on")), Origin: "captured"}}
			}
			g := refusedPlan(t, plan)
			a := familyAudit{family: f}
			a.findings(g)
			if mode == "excluded" {
				require.Len(t, g.Findings[testFamily], 1)
				require.Equal(t, "not_in_model", g.Findings[testFamily][0].Kind)
			} else {
				require.Empty(t, g.Findings)
			}
		})
	}
}

func TestFinding_RemovalSourceRange(t *testing.T) {
	style := &css.Style{StyleSheetID: "1", Range: &css.SourceRange{StartLine: 5, StartColumn: 9}, CSSText: "/*🙂*/\n color:red; padding:2px"}
	p := &css.Property{Text: "color:red;", Range: &css.SourceRange{StartLine: 6, StartColumn: 1, EndLine: 6, EndColumn: 11}}
	require.Equal(t, "/*🙂*/\n            padding:2px", prepareRemoval(style, p).edited)
	p.Range.StartColumn++
	require.Nil(t, prepareRemoval(style, p))
	require.Equal(t, 8, declarationOffset(style.CSSText, 0, 6))
}

func TestFinding_ProbeContracts(t *testing.T) {
	for _, mode := range []string{"exact", "ancestor", "unstable", "no pixels", "outline", "not reachable", "different", "not enabled", "no ancestor proof"} {
		t.Run(mode, func(t *testing.T) {
			g := designlib.NewStateGraph()
			f := &familyPlan{id: testFamily, coverage: designlib.StateCoverage{Checks: &designlib.StateChecks{}}}
			mk := func(pairs ...string) designlib.Evidence {
				assignment := designlib.NewAssignment(pairs...)
				return designlib.Evidence{Example: designlib.ExampleIdentity{Family: testFamily, BaseFP: testFamily, Selector: "#save", Route: "/"}, Env: designlib.Environment{ViewportW: 1280, Chrome: "Chrome"}, Origin: "rendered", Render: "pure", Intent: "probe", Assignment: assignment, Key: assignment.LogicalKey(), Reachable: "unknown", PadRect: designlib.Rect{W: 80, H: 50}, Longhands: map[string]string{"outline-style": "none", "color": "red"}, Measurement: &designlib.StateMeasurement{Width: 40, Height: 30, Ancestors: strings.Repeat("a", 64), TabReachable: true, Enabled: true}}
			}
			base, focus := mk(), mk("self.keyboard-focus=on")
			switch mode {
			case "ancestor":
				focus.Measurement.Ancestors = strings.Repeat("b", 64)
			case "no ancestor proof":
				base.Measurement.Ancestors = ""
				focus.Measurement.Ancestors = ""
			case "unstable":
				focus.Render = "impure: unstable pixels"
			case "outline":
				base.Longhands["outline-style"] = "auto"
				focus.Longhands["outline-style"] = "auto"
			case "not reachable":
				focus.Measurement.TabReachable = false
			case "not enabled":
				base.Measurement.Enabled = false
			case "different":
				focus.Longhands["color"] = "green"
			}
			g.Add(base)
			g.Add(focus)
			require.Len(t, g.Evidence, 2)
			a := familyAudit{family: f, equal: map[[2]int]bool{{0, 1}: mode != "no pixels"}}
			a.findings(g)
			require.Equal(t, mode == "exact", len(g.Findings[testFamily]) == 1)
		})
	}
}

func TestFinding_RemovalBudget(t *testing.T) {
	input := compoundInput()
	plan, remaining := reserveStates(input, nil)
	f := plan.families[0]
	f.coverage.Checks = &designlib.StateChecks{Removals: designlib.MaxFamilyEvidence - f.used}
	require.False(t, f.admit(stateBundle{states: []renderState{{assignment: designlib.NewAssignment("self.pseudo.active=on")}}}, &remaining))
}

func TestFinding_MissingContextProof(t *testing.T) {
	for _, reason := range []string{"needs ancestor .card", "needs sibling .trigger", "needs container card", "needs setup", "rule not matched", "needs ancestor "} {
		t.Run(reason, func(t *testing.T) {
			input := compoundInput()
			plan := planStates(input, nil)
			family := plan.families[0]
			family.coverage.Checks = &designlib.StateChecks{}
			graph := refusedPlan(t, plan)
			for i, e := range graph.Evidence {
				if len(e.Assignment) == 2 {
					graph.Evidence[i].Render = "not_rendered: " + reason
				}
			}
			a := familyAudit{family: family}
			a.findings(graph)
			approved := reason == "needs ancestor .card" || reason == "needs sibling .trigger" || reason == "needs container card"
			require.Equal(t, approved, len(graph.Findings[testFamily]) == 1)
		})
	}
}

func TestFinding_RuleAndRemovalProof(t *testing.T) {
	for _, mode := range []string{"exact", "partner matches", "witness absent", "impure removal", "effective removal", "impure witness", "no pixels"} {
		t.Run(mode, func(t *testing.T) {
			input := compoundInput()
			plan := planStates(input, nil)
			f := plan.families[0]
			f.coverage.Checks = &designlib.StateChecks{}
			g := refusedPlan(t, plan)
			w := f.witnesses[0]
			proof := w.proof()
			audit := familyAudit{family: f, records: g.Evidence}
			x := f.examples[0].example
			i, j := audit.find(x, assignmentOf(w.witness.All[:1])), audit.find(x, assignmentOf(w.witness.All))
			for _, idx := range []int{i, j} {
				e := &g.Evidence[idx]
				e.Render = "pure"
				e.Measurement = &designlib.StateMeasurement{Width: 20, Height: 20}
				e.Longhands = map[string]string{"color": "red"}
			}
			for k := range g.Dimensions[f.id] {
				g.Dimensions[f.id][k].Confidence = "high"
			}
			e := &g.Evidence[j]
			e.MatchedRules = []designlib.MatchedRule{proof}
			removal := designlib.Removal{Render: "pure", Rule: proof.Selector, Declaration: "color: red", Unchanged: true}
			switch mode {
			case "partner matches":
				g.Evidence[i].MatchedRules = []designlib.MatchedRule{proof}
			case "witness absent":
				e.MatchedRules = nil
			case "impure removal":
				removal.Render = "impure: page mutated"
			case "effective removal":
				removal.Unchanged = false
			case "impure witness":
				e.Render = "impure: page mutated"
			}
			if mode == "exact" || mode == "impure removal" || mode == "effective removal" || mode == "impure witness" {
				e.Measurement.Removals = []designlib.Removal{removal}
			}
			audit.equal = map[[2]int]bool{{i, j}: mode != "no pixels"}
			audit.findings(g)
			want := 0
			switch mode {
			case "exact":
				want = 2
			case "impure removal", "effective removal":
				want = 1
			}
			require.Len(t, g.Findings[f.id], want)
		})
	}
}

func TestFinding_PairedAccessibility(t *testing.T) {
	for _, mode := range []string{"fails", "base already fails", "unknown foreground", "unknown background", "state passes", "large text", "base small", "not interactive", "exact boundary", "impure"} {
		t.Run(mode, func(t *testing.T) {
			g := designlib.NewStateGraph()
			family := &familyPlan{id: testFamily, coverage: designlib.StateCoverage{Checks: &designlib.StateChecks{}}}
			for i, a := range []designlib.Assignment{designlib.NewAssignment(), designlib.NewAssignment("self.keyboard-focus=on")} {
				m := &designlib.StateMeasurement{Width: 24, Height: 24, Interactive: true}
				fg := "#000000"
				size := 14.0
				render := "pure"
				if i == 0 {
					switch mode {
					case "base already fails":
						fg = "#bbbbbb"
					case "unknown background":
						fg = ""
					case "base small":
						m.Width = 23
					case "not interactive":
						m.Interactive = false
					}
				} else {
					fg = "#888888"
					m.Width = 23.99
					switch mode {
					case "unknown foreground":
						fg = ""
					case "state passes":
						fg = "#111111"
					case "large text":
						size = 24
					case "exact boundary":
						m.Width = 24
					case "impure":
						render = "impure: unstable pixels"
					}
				}
				m.SetContrast(fg, "#ffffff", size, 400)
				g.Add(designlib.Evidence{Example: designlib.ExampleIdentity{Family: testFamily, BaseFP: testFamily, Selector: "#save", Route: "/"}, Env: designlib.Environment{ViewportW: 1280, Chrome: "Chrome"}, Origin: "rendered", Render: render, Intent: "probe", Assignment: a, Key: a.LogicalKey(), Reachable: "unknown", PadRect: designlib.Rect{W: 80, H: 50}, Longhands: map[string]string{"color": fg}, Measurement: m})
			}
			audit := familyAudit{family: family}
			audit.findings(g)
			kinds := map[string]bool{}
			for _, f := range g.Findings[testFamily] {
				kinds[f.Kind] = true
			}
			require.Equal(t, mode == "fails" || mode == "exact boundary" || mode == "base small" || mode == "not interactive", kinds["contrast"])
			require.Equal(t, mode != "base small" && mode != "not interactive" && mode != "exact boundary" && mode != "impure", kinds["target_size"])
		})
	}
}
