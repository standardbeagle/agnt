package designlib

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestFinding_ContrastThresholds(t *testing.T) {
	for _, tc := range []struct{ size, weight, want float64 }{{23, 400, 4.5}, {24, 400, 3}, {18.5, 700, 4.5}, {19, 700, 3}, {19, 600, 4.5}} {
		var m StateMeasurement
		m.SetContrast("rgb(119, 119, 119)", "rgb(255, 255, 255)", tc.size, tc.weight)
		require.Equal(t, tc.want, m.Threshold)
		require.InDelta(t, 4.478, m.Ratio, .001)
	}
	var m StateMeasurement
	m.SetContrast("rgba(0, 0, 0, 0.5)", "rgb(255, 255, 255)", 14, 400)
	require.Zero(t, m.Ratio)
}

func TestFinding_EvidenceAndExport(t *testing.T) {
	g := NewStateGraph()
	base := graphEvidence()
	hover := graphEvidence("self.pseudo.hover=on")
	id := base.Example.Family
	g.Add(base)
	g.Add(hover)
	f := Finding{Kind: "rule_no_effect", Message: "<script> matches but nothing you can see changes.", Contract: "Witness only", Evidence: []int{0, 1}}
	g.Report(id, g.Evidence, f)
	require.NoError(t, g.validate(nil))
	component := Component{Family: id, Name: "Button"}
	sum := &Summary{Pages: 1, Graph: g, Components: []Component{component}}
	view := buildMatrix(component, StatesSummary{}, g, nil)
	html, err := renderLibrary(sum, "demo", "nonce", view)
	require.NoError(t, err)
	require.Contains(t, string(html), "&lt;script&gt; matches")
	require.Contains(t, string(html), "?matrix="+id+"#"+hover.StableID())
	require.Contains(t, string(html), f.Contract)
	require.Contains(t, string(html), f.Kind)
	doc := string(DesignMD(sum, "demo"))
	require.Contains(t, doc, "## States")
	require.Contains(t, doc, "&lt;script&gt; matches")
	require.NotContains(t, doc, "no measured effect")
	g.Findings[id][0].Evidence[0] = 2
	require.Error(t, g.validate(nil))
	g.Findings[id][0].Evidence[0] = 0
	g.Findings[id][0].Contract = strings.Repeat("x", 2049)
	require.Error(t, g.validate(nil))
}

func TestFinding_StateTokenGuard(t *testing.T) {
	for _, mode := range []string{"near", "token", "base", "low", "impure", "role"} {
		g := NewStateGraph()
		base := graphEvidence()
		e := graphEvidence("self.pseudo.hover=on")
		id := e.Example.Family
		e.Measurement = &StateMeasurement{Width: 100, Height: 24}
		e.Longhands["color"] = "rgb(1, 1, 1)"
		d := Dimension{ID: "self.pseudo.hover", Confidence: "high"}
		sum := Summary{Colors: []Token{{Value: "#000000", Uses: 10, Roles: map[string]int{"text": 10}}}}
		switch mode {
		case "token":
			sum.declared = map[string]bool{"#010101": true}
		case "base":
			base.Longhands["color"] = e.Longhands["color"]
		case "low":
			d.Confidence = "low"
		case "impure":
			e.Render = "impure: unstable pixels"
		case "role":
			sum.Colors[0].Roles = map[string]int{"border": 10}
		}
		g.Add(base)
		g.Add(e)
		g.Dimensions = map[string][]Dimension{id: {d}}
		sum.StateOutliers(g)
		require.Equal(t, mode == "near", len(g.Findings[id]) == 1, mode)
	}
}
