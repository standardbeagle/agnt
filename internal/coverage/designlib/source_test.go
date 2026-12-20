package designlib

import (
	"encoding/json"
	"maps"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestSourceLocation_Validation(t *testing.T) {
	ok := []*SourceLocation{
		nil,
		{File: "src/button.scss", Line: 14, Scope: "declaration"},
		{File: "src/button.scss", Line: 3, Scope: "rule"},
		{Reason: "no source map"},
		{File: "src/button.scss", Reason: "the file changed after this CSS was built; rebuild and crawl again"},
	}
	for _, l := range ok {
		require.True(t, l.valid("declaration", "rule"), "%+v", l)
	}
	bad := []*SourceLocation{
		{Line: 14, Scope: "rule"},                             // a line needs a file
		{File: "/abs/button.scss", Line: 1, Scope: "rule"},    // absolute
		{File: "../button.scss", Line: 1, Scope: "rule"},      // escape
		{File: "src/../button.scss", Line: 1, Scope: "rule"},  // not clean
		{File: "http://x/button.scss", Reason: "r"},           // scheme
		{File: "C:/src/button.scss", Reason: "r"},             // drive
		{File: `src\button.scss`, Reason: "r"},                // backslash
		{File: "src/button.scss"},                             // no line needs a reason
		{File: "src/button.scss", Line: 1},                    // scope required
		{File: "src/button.scss", Line: 1, Scope: "selector"}, // unknown scope
		{File: "src/button.scss", Line: 1, Scope: "rule", Reason: "r"},
		{Reason: "r", Scope: "rule"},
		{File: "src/b.scss", Line: -1, Reason: "r"},
		{Reason: strings.Repeat("r", maxSourceReason+1)},
		{Reason: "bad\x00text"},
	}
	for _, l := range bad {
		require.False(t, l.valid("declaration", "rule"), "%+v", l)
	}
	// A declaration's own location is only its verified line.
	rule := MatchedRule{RuleKey: "k", Source: "s", Selector: ".btn", Declarations: []Declaration{{Property: "color", Value: "red", Edit: &SourceLocation{Reason: "no source map"}}}}
	require.False(t, rule.ValidSelector())
	rule.Declarations[0].Edit = &SourceLocation{File: "src/b.scss", Line: 2, Scope: "rule"}
	require.False(t, rule.ValidSelector())
	rule.Declarations[0].Edit = &SourceLocation{File: "src/b.scss", Line: 2, Scope: "declaration"}
	require.True(t, rule.ValidSelector())
	rule.Edit = &SourceLocation{File: "../b.scss", Line: 1, Scope: "rule"}
	require.False(t, rule.ValidSelector())
	f := Finding{Kind: "contrast", Message: "m", Contract: "c", Evidence: []int{}, Edit: &SourceLocation{File: "/etc/x.scss", Line: 1, Scope: "rule"}}
	require.False(t, f.valid(nil))
}

// Locations are attribution. Rule identity, finding IDs and coalescing
// must not depend on them, so a rebuild between crawls changes nothing.
func TestSourceLocation_NotIdentity(t *testing.T) {
	a := MatchedRule{RuleKey: "k", Source: "s", Selector: ".btn:hover", Edit: &SourceLocation{File: "src/a.scss", Line: 3, Scope: "rule"}}
	b := a
	b.Edit = &SourceLocation{Reason: "no source map"}
	require.True(t, a.SameSelector(b))

	graph := NewStateGraph()
	ids := []string{}
	for i, edit := range []*SourceLocation{{File: "src/a.scss", Line: 3, Scope: "rule"}, {Reason: "no source map"}, nil} {
		base, state := graphEvidence(), graphEvidence("self.keyboard-focus=on")
		base.Example.Selector, state.Example.Selector = "#"+string(rune('a'+i)), "#"+string(rune('a'+i))
		state.MatchedRules = []MatchedRule{{RuleKey: "k", Source: "s", Selector: ".btn:focus", SourceFile: "http://localhost/app.css", Line: 7, Edit: edit, Declarations: []Declaration{{Property: "outline", Value: "none", Line: 8}}}}
		state.Witness = nil
		state.Intent = "probe"
		graph.Add(base)
		graph.Add(state)
		f := Finding{Kind: "no_visible_focus", Message: "m", Contract: "c", Evidence: []int{2 * i, 2*i + 1}}
		f.describe("01234567", graph.Evidence)
		ids = append(ids, f.ID)
		graph.Report("01234567", graph.Evidence, f)
	}
	require.Equal(t, ids[0], ids[1])
	require.Equal(t, ids[0], ids[2])
	require.Len(t, graph.Findings["01234567"], 1)
}

func TestSourceLocation_FitsEvidenceBudget(t *testing.T) {
	e := graphEvidence("self.pseudo.hover=on")
	long := strings.Repeat("d", 400) + ".scss"
	var rules []MatchedRule
	for i := range 12 {
		r := MatchedRule{RuleKey: "k", Source: "s", Selector: ".btn", Index: int64(i), SourceFile: "http://localhost/app.css", Line: 2,
			Edit: &SourceLocation{File: "src/" + long, Line: 2, Scope: "rule"}}
		for range 4 {
			r.Declarations = append(r.Declarations, Declaration{Property: "color", Value: "red", Line: 3, Edit: &SourceLocation{File: "src/" + long, Line: 3, Scope: "declaration"}})
		}
		rules = append(rules, r)
	}
	e.MatchedRules = append(e.MatchedRules, rules...)
	measured := maps.Clone(e.Longhands)
	raw, _ := json.Marshal(e)
	require.Greater(t, len(raw), MaxEvidenceBytes)
	e.FitSources()
	require.True(t, e.FitsStorage())
	require.Equal(t, measured, e.Longhands)
	require.Nil(t, e.MatchedRules[1].Declarations[0].Edit)
	require.NotNil(t, e.MatchedRules[1].Edit, "rule lines outlive declaration lines")
}

func sourceGraph(rule, decl *SourceLocation) (*StateGraph, Component) {
	base, state := graphEvidence(), graphEvidence("self.keyboard-focus=on")
	state.Witness = nil
	state.Intent = "probe"
	state.Longhands["outline-style"] = "none"
	state.MatchedRules = []MatchedRule{{RuleKey: "k", Source: "s", Selector: ".btn:focus", SourceFile: "http://localhost:4953/app.css", Line: 37, Edit: rule,
		Declarations: []Declaration{{Property: "outline", Value: "none", Line: 38, Edit: decl}}}}
	g := NewStateGraph()
	g.Add(base)
	g.Add(state)
	g.Report(base.Example.Family, g.Evidence, Finding{Kind: "no_visible_focus", Message: "No focus", Contract: "Verified", Evidence: []int{0, 1}})
	return g, Component{Family: base.Example.Family, Name: "Button"}
}

func TestSourceLocation_MatrixAndDesignMD(t *testing.T) {
	g, c := sourceGraph(&SourceLocation{File: "src/button.scss", Line: 13, Scope: "rule"}, &SourceLocation{File: "src/button.scss", Line: 14, Scope: "declaration"})
	f := g.Findings[c.Family][0]
	require.Equal(t, "/app.css:38", f.Location(), "source and line stay the served location")
	require.Equal(t, "src/button.scss:14", f.Edit.Path())
	require.Contains(t, f.Next, "Edit src/button.scss:14.")
	summary := &Summary{Pages: 1, Components: []Component{c}, Graph: g}
	doc, err := renderLibrary(summary, "demo", "nonce", buildMatrix(c, StatesSummary{}, g, nil))
	require.NoError(t, err)
	_, article, _ := strings.Cut(string(doc), "<article")
	card, _, _ := strings.Cut(article, "</article>")
	require.Contains(t, card, "<code class=\"mx-where\">src/button.scss:14</code>")
	require.Contains(t, card, "served as /app.css:38")
	require.Less(t, strings.Index(card, "src/button.scss:14"), strings.Index(card, "served as"))
	require.Contains(t, string(DesignMD(summary, "demo")), "in `src/button.scss:14` (served `/app.css:38`)")

	g, c = sourceGraph(&SourceLocation{Reason: "no source map"}, nil)
	f = g.Findings[c.Family][0]
	require.Empty(t, f.Edit.Path())
	require.NotContains(t, f.Next, "Edit ")
	summary = &Summary{Pages: 1, Components: []Component{c}, Graph: g}
	doc, err = renderLibrary(summary, "demo", "nonce", buildMatrix(c, StatesSummary{}, g, nil))
	require.NoError(t, err)
	_, article, _ = strings.Cut(string(doc), "<article")
	card, _, _ = strings.Cut(article, "</article>")
	require.Equal(t, 1, strings.Count(card, "no source line: no source map"), "once per card")
	require.Contains(t, card, "/app.css:38")
	require.NotContains(t, card, "served as")
	require.Contains(t, string(DesignMD(summary, "demo")), "in `/app.css:38` (no source line: no source map)")

	// The build setting is said once per page, and only when a finding needs it.
	g.SourceMapHint = "CSS source maps: PostCSS map: true"
	doc, err = renderLibrary(summary, "demo", "nonce", buildMatrix(c, StatesSummary{}, g, nil))
	require.NoError(t, err)
	require.Equal(t, 1, strings.Count(string(doc), "CSS source maps: PostCSS map: true"))
	require.Equal(t, g.SourceMapHint, g.SourceHint())
	require.Empty(t, g.SourceHint("another family"))
	g.Findings[c.Family][0].Edit = &SourceLocation{Reason: "the stylesheet changed during the crawl"}
	require.Empty(t, g.SourceHint(), "a setting cannot fix this reason")

	// Page text reaches the reason. It stays escaped.
	g, c = sourceGraph(&SourceLocation{Reason: "the map names <script>x</script>, which is not in this project"}, nil)
	summary = &Summary{Pages: 1, Components: []Component{c}, Graph: g}
	doc, err = renderLibrary(summary, "demo", "nonce", buildMatrix(c, StatesSummary{}, g, nil))
	require.NoError(t, err)
	require.NotContains(t, string(doc), "<script>x")
}
