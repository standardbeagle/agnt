package provenance

import (
	"github.com/stretchr/testify/require"
	"strings"
	"testing"
)

const style = ".card { color: #AbC; }"

func request(file string) RuleRequest {
	return RuleRequest{PageOrigin: "https://wp.test", StylesheetURL: "/wp-content/themes/lorem/" + file + "?ver=1", Selector: ".card", Declarations: "color:#abc"}
}
func cssTree(t *testing.T, files map[string]string) ProjectLayout {
	t.Helper()
	files[".wp-env.json"] = `{"mappings":{"wp-content/themes/lorem":"."}}`
	return themeTree(t, files)
}
func TestRuleSearch_UniqueInPreferred(t *testing.T) {
	l := cssTree(t, map[string]string{"a.css": "/* } */\n@media (width > 1px) {\n  " + style + "\n}", "build/copy.css": style})
	r := request("a.css")
	r.AtRules = []string{"@media (width>1px)"}
	c := l.RuleSearch(r)
	require.Equal(t, Mapped, c.Status, "%+v", c)
	require.Equal(t, "a.css", c.Path)
	require.Equal(t, 3, c.Line)
	require.Equal(t, 3, c.Column)
	r.AtRules = []string{"@media print"}
	require.Equal(t, NotFound, l.RuleSearch(r).Status)
}
func TestRuleSearch_PreferredDisagrees(t *testing.T) {
	l := cssTree(t, map[string]string{"a.css": ".card{color:red}", "b.css": style})
	c := l.RuleSearch(request("a.css"))
	require.Equal(t, Inferred, c.Status)
	require.Equal(t, "b.css", c.Path)
	require.Contains(t, c.Reason, "a.css")
}
func TestRuleSearch_GeneratedOnly(t *testing.T) {
	c := cssTree(t, map[string]string{"build/a.css": style}).RuleSearch(request("build/a.css"))
	require.Equal(t, Inferred, c.Status)
	require.Contains(t, c.Reason, "generated")
	require.Contains(t, c.Reason, "WP_DEVTOOL")
}
func TestRuleSearch_TwoCopies(t *testing.T) {
	c := cssTree(t, map[string]string{"a.css": style, "b.css": style}).RuleSearch(request("a.css"))
	require.Equal(t, Candidates, c.Status)
	require.Equal(t, 2, c.Count)
}
func TestRuleSearch_DescendantVsCompound(t *testing.T) {
	l := cssTree(t, map[string]string{"a.css": ".card .title{color:#abc}"})
	r := request("a.css")
	r.Selector = ".card.title"
	require.Equal(t, NotFound, l.RuleSearch(r).Status)
	r.Selector = ".card   .title"
	require.Equal(t, Mapped, l.RuleSearch(r).Status)
}
func TestRuleSearch_StringWhitespaceKept(t *testing.T) {
	l := cssTree(t, map[string]string{"a.css": `.card{content:"two  }  spaces;"}`})
	r := request("a.css")
	r.Declarations = `content:"two } spaces;"`
	require.Equal(t, NotFound, l.RuleSearch(r).Status)
	r.Declarations = `content: "two  }  spaces;";`
	require.Equal(t, Mapped, l.RuleSearch(r).Status)
}
func TestRuleSearch_SameBasenameDifferentURL(t *testing.T) {
	l := cssTree(t, map[string]string{"css/a.css": `.card{background:url('../img/ink.png')}`})
	r := request("css/a.css")
	for _, p := range []string{"/else/ink.png", "../img/ink-aabbccdd.png", "https://other.test/wp-content/themes/lorem/img/ink.png"} {
		r.Declarations = "background:url(" + p + ")"
		require.Equal(t, NotFound, l.RuleSearch(r).Status)
	}
	r.Declarations = "background:url(/wp-content/themes/lorem/img/ink.png)"
	require.Equal(t, Mapped, l.RuleSearch(r).Status)
}
func TestRuleSearch_MinifiedSibling(t *testing.T) {
	l := cssTree(t, map[string]string{"a.min.css": style, "a.css": ".card {opacity: 0.5;}"})
	c := l.RuleSearch(request("a.min.css"))
	require.Equal(t, Candidates, c.Status)
	require.Contains(t, c.Reason, "probably a.css")
}
func TestRuleSearch_CapIsPartial(t *testing.T) {
	l := cssTree(t, map[string]string{"a.css": style})
	r := l.reader()
	r.limit = &limits{files: 1, bytes: 1000, entries: 10}
	idx := build(t.Context(), r, CSS, nil, projectBytes)
	indexFor(l.root).publish(l.root, CSS, idx)
	c := l.RuleSearch(request("a.css"))
	require.False(t, c.Search.Complete)
	require.Equal(t, Candidates, c.Status)
}
func TestProvenanceReader_ForeignOriginRefused(t *testing.T) {
	l := cssTree(t, map[string]string{"a.css": style})
	r := request("a.css")
	r.StylesheetURL = "https://other.test" + r.StylesheetURL
	require.Equal(t, NotFound, l.RuleSearch(r).Status)
}
func TestRuleSearch_Layout(t *testing.T) {
	root := t.TempDir()
	put(t, root, "config/application.php", "")
	put(t, root, "web/wp/index.php", "")
	put(t, root, "web/app/plugins/lorem/a.css", style)
	l := Layout(root)
	r := request("a.css")
	for _, tc := range []struct {
		url    string
		status Status
		reason string
	}{
		{"/app/plugins/lorem/a.css", Mapped, ""},
		{"/wp-includes/a.min.css", NotFound, "SCRIPT_DEBUG"},
		{"/wp-content/plugins/absent/a.css", NotFound, "plugin absent"},
	} {
		r.StylesheetURL = tc.url
		c := l.RuleSearch(r)
		require.Equal(t, tc.status, c.Status)
		require.Contains(t, c.Reason, tc.reason)
	}
}
func TestNegativeOutcomes_NoFalseMapped(t *testing.T) {
	l := cssTree(t, map[string]string{"a.css": style, "page-x.php": "", "index.php": ""})
	r := request("a.css")
	r.Declarations = "color:#abd"
	for _, c := range []Claim{l.RuleSearch(r), Hierarchy(HierarchyInput{BodyClasses: []string{"page"}}, l.Themes[0]), ThemeIdentity([]string{"/wp-content/themes/unknown/a.css"}, l)} {
		require.NotEqual(t, Mapped, c.Status)
		require.NotEmpty(t, strings.TrimSpace(c.Reason))
	}
}
