package designlib

import (
	"net/url"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestStates_MatrixView(t *testing.T) {
	const hostile = `</summary><script>alert("CSS")</script>`
	graph := NewStateGraph()
	base := graphEvidence()
	family := base.Example.Family
	base.Example.Selector = hostile
	graph.Add(base)
	hover := graphEvidence("self.pseudo.hover=on")
	hover.Shot = strings.Repeat("a", 64)
	hover.Example = base.Example
	hover.Longhands["color"] = "blue"
	hover.Witness.Selector = hostile
	hover.MatchedRules = []MatchedRule{*hover.Witness}
	graph.Add(hover)
	graph.Dimensions = map[string][]Dimension{family: {
		{ID: "self.pseudo.hover", Values: []string{"base", "on"}},
		{ID: "self.attr.data-mode", Values: []string{"base", "=open", "=closed"}},
	}}
	component := Component{Family: family, Name: "Button", Variants: []Variant{{FP: base.Example.BaseFP, Name: "btn--primary"}, {FP: "87654321", Name: "btn--ghost"}}}
	summary := &Summary{Pages: 1, Components: []Component{component}}
	render := func(query url.Values) string {
		view := buildMatrix(component, StatesSummary{}, graph, query)
		html, err := renderLibrary(summary, "demo", "nonce", view)
		require.NoError(t, err)
		require.NotContains(t, string(html), "<script")
		require.NotContains(t, string(html), "ZgotmplZ")
		return string(html)
	}
	overview, err := RenderView(summary, "demo", "nonce")
	require.NoError(t, err)
	require.Contains(t, string(overview), "?matrix="+family+"#matrix")
	html := render(nil)
	require.NotContains(t, html, `data-status="Isolated"`)
	require.Contains(t, html, `<span class="mx-diff"><code title="color   red → blue">`)
	for _, expected := range []string{"&lt;script&gt;", "no model bound", "data-mode: closed", "Variant × state", "2 planned · 2 isolated", "Each transition changes one condition", `title="self.pseudo.hover=on"`, `<span>CSS changes from base</span>`, "Not planned", "Node detail", "Matched rules", "All longhand changes", "red → blue", "Reachability", "Findings", ShotsPath + hover.Shot + ".png", `id="` + hover.StableID() + `"`} {
		require.Contains(t, html, expected)
	}
	require.NotContains(t, render(url.Values{"filter": {"0-1"}}), `id="`+base.StableID()+`"`)
	unmeasured := graphEvidence("self.attr.data-mode==closed")
	unmeasured.Render, unmeasured.Longhands = "impure: container resize", nil
	graph.Add(unmeasured)
	require.Contains(t, render(nil), "1 with interference before measurement — container resize")
	for range 38 {
		graph.Add(base)
	}
	collapsed := render(nil)
	require.Contains(t, collapsed, "measured pairs across 1 of 2 variants")
	require.Contains(t, collapsed, "Base → hover")
	require.NotContains(t, collapsed, "No comparable neighbor")
	require.Contains(t, render(url.Values{"x": {"0"}}), "hover: off")
}

func TestStates_MatrixCapturesWithoutRendering(t *testing.T) {
	store, err := Open(t.TempDir())
	require.NoError(t, err)
	component := PageComponent{FP: "12345678", Family: "12345678", N: 1, Kind: "button", Sel: "#save", States: map[string]Style{"focus": {Color: "red"}, "hover": {Color: "blue"}}}
	observation := PageObs{V: 1, URL: "/", W: 1280, Components: []PageComponent{component}}
	require.NoError(t, observation.Validate())
	store.Add(observation, time.Now())
	graph := store.InspectionGraph(store.States())
	require.Nil(t, store.StateGraph())
	require.Len(t, graph.Evidence, 2)
	require.Equal(t, "unknown", graph.Evidence[0].Assignment.Value("self.pseudo.focus"))
	require.Equal(t, 0, graph.Skipped[component.Family].Planned)
	require.Equal(t, 2, graph.Skipped[component.Family].Captured)
	store.SetCrawl(Crawl{Stopped: "timeout", TimeoutSeconds: 900, StatesSkipped: "render interrupted"})
	require.NoError(t, store.Save())
	for _, query := range []url.Values{nil, {"matrix": {component.Family}}} {
		body, err := RenderLibraryView(store, "demo", "nonce", query)
		require.NoError(t, err)
		require.Contains(t, string(body), "900 s limit before states finished rendering")
		require.NotContains(t, string(body), "No eligible")
		require.NotContains(t, string(body), "Only captured")
	}
}

func TestStates_MatrixFindingCards(t *testing.T) {
	base := graphEvidence()
	id := base.Example.Family
	base.Shot = strings.Repeat("b", 64)
	hover := graphEvidence("self.pseudo.hover=on")
	hover.Shot = strings.Repeat("a", 64)
	hover.MatchedRules = []MatchedRule{{RuleKey: "ghost", Source: "/app.css:1", Selector: ".btn--ghost:hover"}, {RuleKey: "script", Source: "/app.css:2", Selector: "</code><script>"}}
	hover.Witness = &hover.MatchedRules[0]
	hover.Measurement = &StateMeasurement{Width: 110, Height: 40}
	hover.Measurement.SetContrast("#b8c2d0", "#ffffff", 14, 600)
	graph := NewStateGraph()
	graph.Add(base)
	graph.Add(hover)
	refused := graphEvidence("self.class.btn--lg=on")
	refused.Render = "not_rendered: needs ancestor <script>"
	graph.Add(refused)
	require.Len(t, graph.Evidence, 3)
	graph.Report(id, graph.Evidence, Finding{Kind: "contrast", Message: "Full claim", Contract: "Full contract", Evidence: []int{0, 1}})
	component := Component{Family: id, Name: "Button"}
	summary := &Summary{Pages: 1, Components: []Component{component}}
	view := buildMatrix(component, StatesSummary{}, graph, nil)
	doc, err := renderLibrary(summary, "demo", "nonce", view)
	require.NoError(t, err)
	html := string(doc)
	require.NotContains(t, html, "<script>")
	for _, want := range []string{"3 planned · 2 isolated · 0 with interference · 1 not rendered · 1 finding", "Full claim", "Full contract", "size: lg", `data-status="not rendered"`, "needs ancestor &lt;script&gt;"} {
		require.Contains(t, html, want)
	}
	_, article, ok := strings.Cut(html, "<article")
	require.True(t, ok)
	card, _, ok := strings.Cut(article, "</article>")
	require.True(t, ok)
	for _, want := range []string{"High", ".btn--ghost:hover", "1.80:1 vs 4.50:1", "View evidence", "#" + hover.StableID(), base.Shot, hover.Shot, "hover", "&lt;script&gt;"} {
		require.Contains(t, card, want)
	}
	require.Equal(t, "keyboard focus + disabled", matrixState(NewAssignment("self.keyboard-focus=on", "self.pseudo.disabled=on")))
}

func TestStates_MatrixBaseContrastBadge(t *testing.T) {
	base := graphEvidence()
	base.Measurement = &StateMeasurement{Width: 40, Height: 22, ContrastReason: "no single direct text node"}
	g := NewStateGraph()
	g.Add(base)
	component := Component{Family: base.Example.Family, Variants: []Variant{{FP: base.Example.BaseFP, Contrast: 2.66}}}
	s := &Summary{Pages: 1, Graph: g, Components: []Component{component}}
	html, err := RenderView(s, "Test", "nonce")
	require.NoError(t, err)
	require.NotContains(t, string(html), "fails AA")
	base.Measurement.ContrastReason = ""
	base.Measurement.SetContrast("#000000", "#ffffff", 14, 400)
	html, err = RenderView(s, "Test", "nonce")
	require.NoError(t, err)
	require.Contains(t, string(html), "AA 21.00:1")
}

func TestStates_MatrixCoreChecksAndCompare(t *testing.T) {
	g := NewStateGraph()
	b := graphEvidence()
	id := b.Example.Family
	c := Component{Family: id, Name: "Button", Variants: []Variant{{FP: b.Example.BaseFP, Name: "Primary"}}}
	for _, key := range []string{"", "self.keyboard-focus=on", "self.pseudo.hover=on", "self.pseudo.disabled=on", "self.attr.aria-disabled==true", "media.forced-colors=active"} {
		e := b
		if key != "" {
			e = graphEvidence(key)
		}
		e.Label = "Export"
		e.Measurement = &StateMeasurement{Width: 32, Height: 24, TabReachable: key == "self.keyboard-focus=on"}
		if key == "self.pseudo.disabled=on" {
			e.Measurement.ContrastReason = "opacity below 1"
		}
		g.Add(e)
	}
	n := g.Skipped[id]
	n.StateCoverage = &StateCoverage{Examples: 1, SyntheticOmitted: "42", NotPlanned: "42"}
	g.Dimensions = map[string][]Dimension{id: {{ID: "self.pseudo.hover", Values: []string{"base", "on"}}, {ID: "media.forced-colors", Values: []string{"base", "active"}}, {ID: "self.class.btn--lg", Values: []string{"base", "on"}}}}
	v := buildMatrix(c, StatesSummary{}, g, nil)
	require.Contains(t, v.Plan.Core, "One real variant · 6 of 6 core checks")
	body, err := renderLibrary(&Summary{Pages: 1, Graph: g, Components: []Component{c}}, "demo", "nonce", v)
	require.NoError(t, err)
	for _, want := range []string{"Not measured: opacity below 1", "6 isolated", "42 untested synthetic combinations", "exempt from WCAG", "Findings only", "Tab-reachable · checked", "App-flow reachability unknown", "Export (/)</strong>", "<b>Variant", "<b>State", "<b>Media"} {
		require.Contains(t, string(body), want)
	}
	n.SinglesOmitted = 1
	require.Contains(t, coreSummary(c, n, v.Frames), "6 of 6 core checks")
	n.SinglesOmitted = 0
	v.Frames[1].Render = "impure: page mutated"
	require.Contains(t, coreSummary(c, n, v.Frames), "5 of 6 core checks")
	v = buildMatrix(c, StatesSummary{}, g, url.Values{"x": {"0"}, "y": {"1"}})
	require.Equal(t, []string{"hover: off", "hover: on"}, v.GridHeaders)
	require.Equal(t, "forced-colors: active", v.Grid[1].Label)
	require.Contains(t, v.CompareSelected, "Export (/)")
	require.Contains(t, v.CompareExamples[0].Href, "x=0&y=1#compare")
}

func TestStates_ExclusiveSuggestions(t *testing.T) {
	f := FamilyStates{Family: "abcdef12"}
	for _, name := range []string{"btn--danger", "btn--ghost", "btn--lg", "btn--sm", "btn--bad\"", "btn--both"} {
		f.Dims = append(f.Dims, Dimension{ID: "self.class." + name, ProbablyExclusive: "naming"})
	}
	f.Variants = []VariantStates{{ClassCounts: map[string]int{"btn--ghost": 1, "btn--both": 1}}}
	want := []string{`exclusive "btn--danger" "btn--ghost"`, `exclusive "btn--lg" "btn--sm"`}
	require.Equal(t, want, f.ExclusiveSuggestions(nil))
	require.Equal(t, want[:1], f.ExclusiveSuggestions([][]string{{"btn--lg", "btn--sm"}}))
	g := NewStateGraph()
	v := buildMatrix(Component{Family: f.Family}, StatesSummary{Families: []FamilyStates{f}}, g, nil)
	require.Equal(t, want, v.Suggestions)
}

func TestStates_MatrixInvestigation(t *testing.T) {
	g := NewStateGraph()
	id := graphEvidence().Example.Family
	c := Component{Family: id, Name: "button", Variants: []Variant{{FP: "aaaa0001", Name: "btn"}, {FP: "aaaa0002", Name: "btn--link"}}}
	g.Dimensions = map[string][]Dimension{id: {{ID: "self.keyboard-focus", Values: []string{"base", "on"}}, {ID: "media.forced-colors", Values: []string{"base", "active"}}}}
	for _, v := range []Variant{c.Variants[1], c.Variants[0]} {
		for _, a := range [][]string{nil, {"self.keyboard-focus=on"}, {"media.forced-colors=active"}, {"self.keyboard-focus=on", "media.forced-colors=active"}, {"self.pseudo.hover=on"}} {
			e := graphEvidence(a...)
			e.Example.BaseFP = v.FP
			e.Label = v.Name
			e.Measurement = &StateMeasurement{Width: 80, Height: 32, TabReachable: true}
			g.Add(e)
		}
	}
	g.Report(id, g.Evidence, Finding{Kind: "no_match", Rule: ".card .btn--link:hover", Message: "no context", Contract: "context", Evidence: []int{4}})
	g.Report(id, g.Evidence, Finding{Kind: "no_visible_focus", Rule: ".btn:focus", Message: "no focus", Contract: "focus", Source: "/test.css", Line: 31, Evidence: []int{0, 1}})
	v := buildMatrix(c, StatesSummary{}, g, url.Values{"filter": {"findings"}, "x": {"0"}, "y": {"1"}})
	require.Len(t, v.Rows, 2)
	require.Contains(t, v.Grid[1].Cells[1].Note, "No visible focus detected")
	require.Empty(t, v.Cell(8).Note)
	require.Contains(t, v.Cell(4).Warning, "Rule not tested in its context")
	require.Equal(t, "no_visible_focus", v.Findings[0].Kind)
	require.Contains(t, v.Findings[0].Links[0].Label, "btn--link (/) · base")
	require.Len(t, v.Vertical, len(v.Horizontal))
	require.True(t, v.Vertical[0].Disabled)
	require.True(t, v.Horizontal[1].Disabled)
	require.Equal(t, "#"+g.Evidence[0].StableID(), v.Findings[0].Links[0].Raw)
	require.NotContains(t, v.Findings[0].Links[0].Label, g.Evidence[0].StableID())
	require.Equal(t, "findings", v.Form.Get("filter"))
	focused := buildMatrix(c, StatesSummary{}, g, url.Values{"issues": {"1"}})
	require.Equal(t, []string{"hover", "keyboard focus"}, focused.GridHeaders)
	require.Len(t, focused.Grid, 1)
	require.Equal(t, "btn--link", focused.Grid[0].Label)
	require.Equal(t, "All states", focused.IssueFilter.Label)
	v = buildMatrix(c, StatesSummary{}, g, nil)
	// The three open evidence records come first, including the focus
	// baseline. The remaining rows retain component order.
	for i, index := range []int{0, 1, 4} {
		require.Equal(t, g.Evidence[index].StableID(), v.Rows[i].ID)
		require.NotEmpty(t, v.Rows[i].Findings)
	}
	require.Equal(t, "btn", v.Rows[3].Variant)
	require.Equal(t, "btn--link", v.Rows[8].Variant)
	s := &Summary{Pages: 1, Components: []Component{c}, Graph: g}
	for _, view := range []*matrixView{nil, v} {
		body, err := renderLibrary(s, "Test", "nonce", view)
		require.NoError(t, err)
		_, highlights, ok := strings.Cut(string(body), `aria-label="Top findings"`)
		if view != nil {
			require.False(t, ok)
			require.Contains(t, string(body), `href="#findings"`)
			continue
		}
		require.True(t, ok)
		highlights, _, _ = strings.Cut(highlights, "</ul>")
		for _, want := range []string{"/test.css:31", "Visible keyboard focus", "btn--link", "?matrix=" + id + "#finding-", "#" + g.Evidence[1].StableID()} {
			require.Contains(t, highlights, want)
		}
	}
	require.Equal(t, "0 0 #aabbcc, #ff000080", displayColors("0 0 rgb(170, 187, 204), rgba(255, 0, 0, 0.5)"))
}

func TestStates_MatrixPredicates(t *testing.T) {
	a := NewAssignment("self.attr.aria-disabled==true", "self.class.btn--danger=on")
	require.Equal(t, Assignment{"self.attr.aria-disabled=true", "self.class.btn--danger=on"}, a.Display())
	require.Equal(t, "=true", a.Value("self.attr.aria-disabled"))
	dims := []Dimension{{ID: "media.forced-colors", Values: []string{"active"}}, {ID: "self.attr.aria-disabled", Values: []string{"=true"}}, {ID: "self.class.btn--danger", Values: []string{"on"}}}
	pairs := omittedForcedPairs(2, dims, []Evidence{{Origin: "rendered", Assignment: NewAssignment("self.attr.aria-disabled==true", "media.forced-colors=active")}})
	require.Equal(t, map[string]int{"self.attr.aria-disabled=true": 1, "self.class.btn--danger=on": 2}, pairs)
}

func TestStates_MatrixTextContrast(t *testing.T) {
	// Read both themes from the shipped styles, including text on tinted cells.
	check := func(fg, bg string) {
		t.Helper()
		require.GreaterOrEqualf(t, contrastRatio(fg, bg), 4.5, "%s on %s", fg, bg)
	}
	colors := func(css, pattern string) []string {
		t.Helper()
		m := regexp.MustCompile(pattern).FindStringSubmatch(css)
		require.NotNil(t, m, pattern)
		return m[1:]
	}
	for theme, root := range regexp.MustCompile(":root[{][^}]+").FindAllString(baseCSS, -1) {
		value := func(key string) string { return colors(root, "--"+key+":(#[a-f0-9]{6})")[0] }
		check(value("bad"), value("badbg"))
		check(value("ok"), value("okbg"))
		for _, bg := range []string{value("soft"), value("badbg"), value("okbg"), []string{"#ffffff", "#181a22"}[theme]} {
			check(value("muted"), bg)
			check(value("bad"), bg)
		}
		themed := func(selector, prop string) string {
			return colors(matrixCSS, regexp.QuoteMeta(selector)+"[{][^}]*?"+prop+":[l]ight-dark[(](#[a-f0-9]{6}),(#[a-f0-9]{6})[)]")[theme]
		}
		muted := themed("body:has(#matrix)", "--muted")
		check(muted, themed("body:has(#matrix)", "--soft"))
		for _, selector := range []string{`.mx-pill[data-status="not rendered"]`, `.mx-pill[data-status="Interference"]`, "#compare .mx-issue", `#compare .mx-issue[data-severity="Review"]`} {
			bg := themed(selector, "background")
			if strings.HasPrefix(selector, "#compare") {
				selector += " a"
				check(muted, bg)
			}
			check(themed(selector, "color"), bg)
		}
	}
	for _, selector := range []string{".conf.review", ".aa.review", ".partial"} {
		rule := colors(baseCSS, regexp.QuoteMeta(selector)+"[{]([^}]+)")[0]
		check(colors(rule, ";?color:(#[a-f0-9]{6})")[0], colors(rule, "background:(#[a-f0-9]{6})")[0])
	}
}

func TestStates_MatrixMeasurements(t *testing.T) {
	base, forced := graphEvidence(), graphEvidence("media.forced-colors=active")
	base.Measurement = &StateMeasurement{Ratio: 7.9, Threshold: 4.5}
	forced.Env.Media = map[string]string{"forced-colors": "active"}
	forced.Measurement = &StateMeasurement{ContrastReason: "opacity below 1"}
	v := matrixView{Frames: []Evidence{base, forced, graphEvidence("self.pseudo.disabled=on")}}
	v.Frames[2].Measurement = &StateMeasurement{ContrastReason: "opacity below 1"}
	require.Equal(t, "contrast 7.90:1, passes", v.Cell(0).Detail)
	require.Equal(t, "not measured: opacity below 1", v.Cell(1).Detail)
	require.Equal(t, "disabled: contrast exempt", v.Cell(2).Detail)
	v.graph(Component{}, []Dimension{{ID: "media.forced-colors"}}, nil, nil)
	require.Equal(t, []axisCount{{"Media", "forced-colors", 1}}, v.Totals)
}

func TestStates_MatrixRoundedPreview(t *testing.T) {
	e := graphEvidence()
	e.Subject = Rect{X: 20, Y: 20, W: 90, H: 40}
	e.PadRect = Rect{W: 130, H: 80}
	e.Shot = strings.Repeat("c", 64)
	e.Longhands["border-top-left-radius"] = "8px"
	e.Longhands["border-top-right-radius"] = "8px; color: red"
	shadow, focus := e, e
	shadow.Longhands = map[string]string{"box-shadow": "0 0 12px #000"}
	focus.Longhands = map[string]string{"outline-width": "6px", "outline-offset": "3px", "outline-style": "solid"}
	focus.Measurement = &StateMeasurement{FocusPaintChanged: true}
	v := buildMatrix(Component{}, StatesSummary{}, NewStateGraph(), nil)
	v.Frames = []Evidence{e, shadow, focus}
	body, err := renderLibrary(&Summary{Pages: 1}, "demo", "nonce", v)
	require.NoError(t, err)
	require.Contains(t, string(body), "round 8.00000% 0.00000% 0.00000% 0.00000% / 16.00000%")
	require.Contains(t, string(body), ".shot-2{width:130px")
	require.Contains(t, string(body), ".shot-3{width:108px")
	require.NotContains(t, string(body), ".shot-2{--crop:")
	require.NotContains(t, string(body), ".shot-3{--crop:")
}

func TestStates_MatrixExtraChecks(t *testing.T) {
	g := NewStateGraph()
	b := graphEvidence()
	id := b.Example.Family
	c := Component{Family: id, Variants: []Variant{{FP: b.Example.BaseFP}}}
	for _, e := range []Evidence{b, graphEvidence("self.pseudo.hover=on"), graphEvidence("self.class.btn--lg=on"), graphEvidence("self.keyboard-focus=on", "media.forced-colors=active")} {
		e.Measurement = &StateMeasurement{Width: 80, Height: 40}
		g.Add(e)
	}
	g.Skipped[id].StateCoverage = &StateCoverage{NotPlanned: "0"}
	summary := &Summary{Graph: g, Components: []Component{c}, Pages: 1}
	v := buildMatrix(c, StatesSummary{}, g, url.Values{"filter": {"extra"}})
	require.Len(t, v.Rows, 2)
	require.Equal(t, "Media pairs", v.Rows[0].Group)
	require.Equal(t, "Modifiers", v.Rows[1].Group)
	for _, view := range []*matrixView{nil, v} {
		body, err := renderLibrary(summary, "Test", "nonce", view)
		require.NoError(t, err)
		require.Contains(t, string(body), `2 core + <a href="?matrix=01234567&amp;filter=extra#records">2 more</a> = 4 states rendered`)
	}
}

func TestStates_MatrixSpaceChange(t *testing.T) {
	makeGraph := func(omitted string) *StateGraph {
		g := NewStateGraph()
		g.Add(graphEvidence())
		g.Skipped["01234567"].StateCoverage = &StateCoverage{NotPlanned: omitted}
		return g
	}
	old, g := makeGraph("5375"), makeGraph("2687")
	old.Dimensions = map[string][]Dimension{"01234567": {{ID: "self.pseudo.focus"}}}
	g.comparePrevious(old)
	g.Reviews = map[string][]Review{"01234567": {{Kind: "no_visible_focus", Status: "resolved", Previous: 1, Rechecked: 1}}}
	v := buildMatrix(Component{Family: "01234567"}, StatesSummary{}, g, nil)
	body, err := renderLibrary(&Summary{Pages: 1}, "Test", "nonce", v)
	require.NoError(t, err)
	_, banner, ok := strings.Cut(string(body), `<aside class="mx-review">`)
	require.True(t, ok)
	banner, _, _ = strings.Cut(banner, "</aside>")
	require.Contains(t, banner, "Possible combinations fell from 5,376 to 2,688")
	require.Contains(t, banner, "Both crawls rendered 1 state.")
}
