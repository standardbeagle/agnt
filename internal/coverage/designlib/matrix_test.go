package designlib

import (
	"net/url"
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
	for _, expected := range []string{"&lt;script&gt;", "no model bound", "data-mode: closed", "Variant × state", "2 planned · 2 pure", "What is this?", `title="self.pseudo.hover=on"`, `data-status="pure"`, "Not planned", "Node detail", "Matched rules", "Longhand changes from base", "red → blue", "Reachability", "Findings", ShotsPath + hover.Shot + ".png", `id="` + hover.StableID() + `"`} {
		require.Contains(t, html, expected)
	}
	require.NotContains(t, render(url.Values{"filter": {"0-1"}}), `id="`+base.StableID()+`"`)
	unmeasured := graphEvidence("self.attr.data-mode==closed")
	unmeasured.Render, unmeasured.Longhands = "impure: container resize", nil
	graph.Add(unmeasured)
	require.Contains(t, render(nil), "1 impure before measurement — container resize")
	for range 38 {
		graph.Add(base)
	}
	collapsed := render(nil)
	require.Contains(t, collapsed, "Transitions across variants")
	require.Contains(t, collapsed, "hover · base → on")
	require.NotContains(t, collapsed, "No comparable neighbor")
	require.Contains(t, render(url.Values{"x": {"0"}}), "Base example · data-mode × hover")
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
}

func TestStates_MatrixFindingCards(t *testing.T) {
	base := graphEvidence()
	id := base.Example.Family
	base.Shot = strings.Repeat("b", 64)
	hover := graphEvidence("self.pseudo.hover=on")
	hover.Shot = strings.Repeat("a", 64)
	hover.MatchedRules = []MatchedRule{{Selector: ".btn--ghost:hover"}, {Selector: "</code><script>"}}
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
	for _, want := range []string{"3 planned · 2 pure · 0 impure · 1 not rendered · 1 finding", "Full claim", "Full contract", "size: lg", `data-status="not rendered"`, "needs ancestor &lt;script&gt;"} {
		require.Contains(t, html, want)
	}
	_, article, ok := strings.Cut(html, "<article")
	require.True(t, ok)
	card, _, ok := strings.Cut(article, "</article>")
	require.True(t, ok)
	for _, want := range []string{"High", ".btn--ghost:hover", "1.80:1 vs 4.5:1", "View evidence", "#" + hover.StableID(), base.Shot, hover.Shot, "hover", "&lt;script&gt;"} {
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
	require.Contains(t, string(html), "AA 21:1")
}
