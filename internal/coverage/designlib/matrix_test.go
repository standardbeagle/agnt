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
	component := Component{Family: family, Name: "Button"}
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
	for _, expected := range []string{"&lt;script&gt;", "no model bound", "self.attr.data-mode · =closed", "Base example · self.attr.data-mode × self.pseudo.hover", "Not planned", "Node detail", "Matched rules", "Longhand changes from base", "red → blue", "Reachability", "Findings", ShotsPath + hover.Shot + ".png", "record-2"} {
		require.Contains(t, html, expected)
	}
	require.NotContains(t, render(url.Values{"filter": {"0-1"}}), `id="record-1"`)
	unmeasured := graphEvidence("self.attr.data-mode==closed")
	unmeasured.Render, unmeasured.Longhands = "impure: container resize", nil
	graph.Add(unmeasured)
	require.Contains(t, render(nil), "1 impure before measurement — container resize")
	for range 38 {
		graph.Add(base)
	}
	collapsed := render(nil)
	require.Contains(t, collapsed, "Collapsed to one node per dimension value")
	require.Contains(t, collapsed, "self.pseudo.hover=base")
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
