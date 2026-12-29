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
	for _, mode := range []string{"exact", "partner matches", "different rule", "witness absent", "impure removal", "effective removal", "impure witness", "no pixels"} {
		t.Run(mode, func(t *testing.T) {
			input := compoundInput()
			input.states.RuleKeys = []string{"sheet.1"}
			plan := planStates(input, nil)
			f := plan.families[0]
			f.coverage.Checks = &designlib.StateChecks{}
			g := refusedPlan(t, plan)
			w := f.witnesses[0]
			proof := w.proof()
			require.Equal(t, "sheet.1", proof.RuleKey)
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
			case "different rule":
				e.MatchedRules[0].RuleKey = "sheet.2"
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
			require.Equal(t, mode != "not interactive" && mode != "exact boundary" && mode != "impure", kinds["target_size"])
		})
	}
}

func TestFinding_ContrastOnExistingAndForcedModifier(t *testing.T) {
	const hover = "self.pseudo.hover=on"
	const modifier = "self.class.is-loading=on"
	for _, mode := range []string{"same transition", "different rule", "different paint", "impure partner", "no direct hover"} {
		t.Run(mode, func(t *testing.T) {
			g := designlib.NewStateGraph()
			f := &familyPlan{id: testFamily, coverage: designlib.StateCoverage{Checks: &designlib.StateChecks{}}}
			g.Dimensions = map[string][]designlib.Dimension{testFamily: {flagDimension("is-loading"), {ID: "self.pseudo.hover", Confidence: "high"}}}
			add := func(selector, color string, parts ...string) {
				m := &designlib.StateMeasurement{}
				m.SetContrast(color, "#ffffff", 14, 400)
				e := designlib.Evidence{Example: designlib.ExampleIdentity{Family: testFamily, Selector: selector}, Origin: "rendered", Render: "pure", Measurement: m, Assignment: designlib.NewAssignment(parts...)}
				if e.Assignment.Value("self.pseudo.hover") == "on" {
					e.MatchedRules = []designlib.MatchedRule{{Selector: ".is-loading:hover"}}
				}
				g.Evidence = append(g.Evidence, e)
			}
			add("#plain", "#333333")
			add("#plain", "#000000", modifier)
			add("#plain", "#aaaaaa", modifier, hover)
			add("#loading", "#000000")
			add("#loading", "#aaaaaa", hover)
			switch mode {
			case "different rule":
				g.Evidence[4].MatchedRules[0].Selector = ".other:hover"
			case "different paint":
				g.Evidence[1].Measurement.SetContrast("#111111", "#ffffff", 14, 400)
			case "impure partner":
				g.Evidence[1].Render = "impure: page mutated"
			case "no direct hover":
				g.Evidence = g.Evidence[:4]
			}
			a := familyAudit{family: f}
			a.findings(g)
			findings := g.Findings[testFamily]
			switch mode {
			case "same transition":
				require.Len(t, findings, 1)
				require.Contains(t, findings[0].Message, "in hover falls from 21.00:1")
				require.ElementsMatch(t, []int{0, 1, 2, 3, 4}, findings[0].Evidence)
			case "no direct hover":
				require.Len(t, findings, 1)
				require.Contains(t, findings[0].Message, ".is-loading + hover")
			default:
				require.Len(t, findings, 2)
			}
		})
	}
}

func TestFinding_EffectOnAnotherVariant(t *testing.T) {
	for _, mode := range []string{"longhands", "pixels", "impure", "unchanged"} {
		t.Run(mode, func(t *testing.T) {
			input := compoundInput()
			other := input.components[0].Variants[0]
			other.FP = "abcd5678"
			other.Example.Sel = "#other"
			input.components[0].Variants = append(input.components[0].Variants, other)
			v := input.states.Families[0].Variants[0]
			v.FP = other.FP
			input.states.Families[0].Variants = append(input.states.Families[0].Variants, v)
			plan := planStates(input, nil)
			g := refusedPlan(t, plan)
			f := plan.families[0]
			f.coverage.Checks = &designlib.StateChecks{}
			a := familyAudit{family: f, records: g.Evidence, equal: map[[2]int]bool{}}
			for _, w := range f.witnesses {
				x := f.examples[w.example].example
				i, j := a.find(x, assignmentOf(w.witness.All[:1])), a.find(x, assignmentOf(w.witness.All))
				g.Evidence[i].Render = "pure"
				e := &g.Evidence[j]
				e.Render = "pure"
				e.MatchedRules = []designlib.MatchedRule{w.proof()}
				a.equal[[2]int{i, j}] = true
				if x == f.examples[1].example {
					switch mode {
					case "longhands", "impure":
						e.Longhands = map[string]string{"color": "red"}
						if mode == "impure" {
							e.Render = "impure: page mutated"
						}
					case "pixels":
						a.equal[[2]int{i, j}] = false
					}
				}
			}
			a.findings(g)
			if mode == "impure" || mode == "unchanged" {
				require.Len(t, g.Findings[testFamily], 1)
				require.Equal(t, "rule_no_effect", g.Findings[testFamily][0].Kind)
			} else {
				require.Empty(t, g.Findings)
			}
		})
	}
}

func TestFinding_Cascade(t *testing.T) {
	makeMatch := func(name, layer string, ids int64, important bool) *css.RuleMatch {
		r := &css.Rule{Origin: css.StyleSheetOriginRegular, SelectorList: &css.SelectorList{Selectors: []*css.Value{{Text: name, Specificity: &css.Specificity{A: ids}}}}, Style: &css.Style{CSSProperties: []*css.Property{{Name: "padding", Important: important}}}}
		if layer != "" {
			r.Layers = []*css.Layer{{Text: layer}}
		}
		return &css.RuleMatch{Rule: r, MatchingSelectors: []int64{0}}
	}
	layers := &css.LayerData{SubLayers: []*css.LayerData{{Name: "base", Order: 1}, {Name: "theme", Order: 2}}}
	owner := makeMatch(".button:hover", "", 0, false)
	matches := []*css.RuleMatch{owner, makeMatch(".first", "", 0, false), makeMatch("#id", "", 1, false), makeMatch(".last", "", 0, false), makeMatch("#base", "base", 1, false), makeMatch(".theme", "theme", 0, false)}
	check := func(want []string) {
		t.Helper()
		others, winner := cascade(matches, nil, layers, owner.Rule, owner.Rule.Style.CSSProperties[0])
		require.Equal(t, want, others)
		require.Equal(t, want[0], winner)
	}
	check([]string{"#id", ".last", ".first", ".theme", "#base"})
	matches = append(matches, makeMatch("#strong", "", 1, true), makeMatch(".earliest", "base", 0, true), makeMatch(".later", "theme", 0, true))
	check([]string{".earliest", ".later", "#strong", "#id", ".last", ".first", ".theme", "#base"})
}

func TestFinding_DeclarationRequiresAllMeasuredMatches(t *testing.T) {
	const label = ".btn:hover"
	removal := designlib.Removal{Rule: label, Declaration: "color:red", Render: "pure", Unchanged: true, Winner: "#save"}
	records := []designlib.Evidence{{Measurement: &designlib.StateMeasurement{Removals: []designlib.Removal{removal}}}, {Measurement: &designlib.StateMeasurement{}}}
	audit := familyAudit{records: records}
	var findings []designlib.Finding
	check := func() {
		audit.declarations(label, []int{0, 1}, func(f designlib.Finding) { findings = append(findings, f) })
	}
	check()
	require.Empty(t, findings, "no experiment on the second example")
	removal.Unchanged = false
	records[1].Measurement.Removals = []designlib.Removal{removal}
	check()
	require.Empty(t, findings, "visible effect on the second example")
	records[1].Measurement.Removals[0].Unchanged = true
	check()
	require.Len(t, findings, 1)
	require.Equal(t, []int{0, 1}, findings[0].Evidence)
	require.Equal(t, "#save", findings[0].Winner)
}

func TestFinding_RealTargetPreferred(t *testing.T) {
	input := plannerInput(flagDimension("btn--link"))
	plan := planStates(input, nil)
	family := plan.families[0]
	family.coverage.Checks = &designlib.StateChecks{}
	primary := family.examples[0].example
	link := primary
	link.Selector = "#link"
	for _, real := range []bool{false, true} {
		g := designlib.NewStateGraph()
		g.Dimensions = map[string][]designlib.Dimension{testFamily: family.dimensions}
		add := func(x designlib.ExampleIdentity, height float64, parts ...string) {
			a := designlib.NewAssignment(parts...)
			g.Add(designlib.Evidence{Example: x, Origin: "rendered", Render: "pure", Reachable: "unknown", Intent: "probe", Assignment: a, Key: a.LogicalKey(), Env: designlib.Environment{ViewportW: 1280, Chrome: "Chrome"}, PadRect: designlib.Rect{W: 120, H: 80}, Longhands: map[string]string{"color": "red"}, Measurement: &designlib.StateMeasurement{Interactive: true, Width: 90, Height: height}})
		}
		add(primary, 40)
		add(primary, 19, "self.class.btn--link=on")
		if real {
			family.variants[link] = designlib.Variant{Classes: []string{"btn", "btn--link"}}
			add(link, 19)
		}
		audit := familyAudit{family: family}
		audit.findings(g)
		fs := g.Findings[testFamily]
		require.Len(t, fs, 1)
		require.Equal(t, "target_size", fs[0].Kind)
		require.Equal(t, !real, strings.Contains(fs[0].Message, "simulated"))
		if real {
			require.Equal(t, []int{2}, fs[0].Evidence)
			require.Equal(t, 1, fs[0].Affected.Count)
		}
	}
}

func TestFinding_ContextInventory(t *testing.T) {
	pages := contextInventory{"/": {Counts: map[string]int{".card": 3, "container:article": 2}}, "/other": {}}
	require.Contains(t, pages.describe("ancestor", ".card"), "3 .card elements on 1 route; none of the tested examples is inside one")
	require.Contains(t, pages.describe("sibling", ".trigger"), "No .trigger elements found across 2 checked routes")
	require.Contains(t, pages.describe("container", "article"), "2 article container elements")
	pages["/other"] = contextPage{Partial: true}
	require.Contains(t, pages.describe("ancestor", ".card"), "Count unavailable")
	require.Contains(t, pages.describe("ancestor", ".card > .nested"), "count unavailable")
}

func TestFinding_ContextNext(t *testing.T) {
	require.Equal(t, "Is .card .btn--link:hover meant to apply? If so, render a link inside a .card in a test page or story, then crawl this component again with start set to that page. If not, correct or remove the selector.", contextNext(designlib.Variant{Role: "link", Tag: "div"}, ".card .btn--link:hover", "ancestor", ".card"))
	require.Equal(t, "Is .toggle + .btn meant to apply? If so, render a button next to a .toggle in a test page or story, then crawl this component again with start set to that page. If not, correct or remove the selector.", contextNext(designlib.Variant{Tag: "button"}, ".toggle + .btn", "sibling", ".toggle"))
	require.Equal(t, "Is this selector meant to apply? If so, render a control in a panel container in a test page or story, then crawl this component again with start set to that page. If not, correct or remove the selector.", contextNext(designlib.Variant{}, "", "container", "panel"))
}
